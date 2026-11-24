# kg-medium-tier-completeness

Make the KG `MEDIUM` tier honest: declare in code the absences that were undeclared, and pin each
declaration with a test. `kg.relationship-cycle` stays the only `HIGH`; no tier moves.
Branch `feat/kg-medium-tier-completeness`, base `8a7ebe89`.

## Specs

S1. Gap 1 is REFUTED, not closed. The premise — "**Four health axes can NEVER report "not measured".**" and "**So their green cannot distinguish "measured and clean" from "never evaluated"**" — does not hold: `packages/llmwiki-kg/ts/src/core/health/report.ts:70-78` composes every axis with no try/catch and no per-axis guard, so one unmeasurable axis means the whole report is never produced and a served A1a/A1b/A1c/A3/A4 record is always a real measurement. The measurement is total on all three modules: A1a/A1b/A1c population is `rows.length` of one `select` (`core/health/attribution.ts:389-390`), A3 is a single `count(*)` (`core/health/endpoint-integrity.ts:106-118`), A4 is `count(*) filter` per table over a `not null` two-value domain (`core/health/class-composition.ts:126-136`; DDL `packages/llmwiki-kg/db/migration_kg_ontology_verdict.sql:54-55,61-62,75-78,102-105`), so `accepted + rejected == count(*)` and no row class vanishes. `measured-empty` (`packages/foundation/src/health-report.ts:96-100`, produced at `:306`) is the reachable, pinned separator between "measured nothing" and "measured and clean". This spec records the refutation and declares the exclusion in code with a pin. It adds NO refusal branch: no axis in the package refuses on an unavailable read (precedents refuse on declaration content or permanent structural impossibility only).

S2. Gap 2 — quote verbatim: "**`kg.relationship-unattributed-result` has NO axis at all.** It appears in `lint_kg` findings and never in any axis state. **Either give it an axis or declare in code beside it why it has none** — an undeclared absence and a declared exclusion look identical to a test." Two rules carry the defect at head, not one: `kg.relationship-unattributed-result` (`core/rdf/rules.ts:44`, emitted `core/rdf/validate.ts:245-248`, exclusion written only as prose at `core/rdf/rules.ts:16-29`) AND `kg.ontology-acyclicity-undeclared` (`core/lint/type-consistency.ts:92`, emitted `:241`, in the `RuleId` union `mcp/accept-finding.ts:179-187` and `RULE_ANCHORS` `:189,232`, filtered by no axis). The fix is a DECLARED exclusion per rule id, exhaustive over `RuleId` so a new rule id cannot be added without declaring its axis or its exclusion, and test-readable. NO new axis is added: the served axis array is pinned at `mcp/lint-kg.test.ts:306` (`toHaveLength(9)`).

S3. Gap 3 — quote verbatim: "**MCP `lint_kg` refolds six axes but travels `A7`/`A11` unfiltered** …, **so axes and findings disagree once a finding is accepted.** **Make the two agree, or declare why they must differ.**" At head the six finding-derived axes ARE refolded (`mcp/lint-kg.ts:147-161`, calling `:202-205`) and `A7`/`A11` are not finding-derived, so they cannot disagree: `A7` is an unconditional structural refusal (`core/lint/duplicate-entity-axis.ts:53-55`) and `A11` composes declared types over stored rows. The reason therefore lives only as prose (`mcp/lint-kg.ts:134-146`), reachable by no test. The fix is the second arm of the spec: declare why they differ, as data, with a pin. The MCP response shape is NOT changed.

S4. Every gap carries a test that fails at head and passes after. Quote verbatim: "**Each gap needs a test that fails on the current behaviour and passes after** — observe RED before the fix." For a declaration the RED is the absent export (a compile error or `undefined`), and that must be reported verbatim as the observed RED; a behaviour characterization that is green at head must be labelled as characterization, never as the RED.

S5. The `?? []` tolerance shipped in `8a7ebe89` gets its missing regression pin. Quote verbatim: "**Also add the missing regression pin for the `?? []` tolerance fix shipped in `8a7ebe89`** (proven there by an independent probe, never committed as a case). A prior probe you can re-use conceptually: a classifier that returns `undefined` must not throw." The tolerance is single-sited at `packages/wiki/src/dimensions/coordinator.ts:1001` (`return stampClassifierFindings(options.classifyThreats?.(input) ?? []);`), reached through `threatClassifierOf` (`packages/wiki/src/services/ingest/service.ts:671-672`). No test in the repository returns `undefined` from `classifyThreats` (verified: no hits). Because the fix already shipped, RED must be proven by the reverse: temporarily remove ` ?? []` at `coordinator.ts:1001`, observe the pin fail, restore, observe it pass. The temporary removal is never committed.

S6. The `rows[0] ?? { population: 0, dangling: 0 }` style fallbacks stay. Quote verbatim: "**Do not remove them and do not add a refusal.** … **One comment beside each: `count(*) returns exactly one row, so this fallback is a type guard and not a reachable measurement path`.** … **Removing it would mean asserting `rows[0]!`, which is strictly worse.**" Applies to `core/health/endpoint-integrity.ts:117` and `core/health/class-composition.ts:135`.

S7. Invariants and exclusions. "**`kg.relationship-cycle` stays the only `HIGH`; the other seven KG rules are `MEDIUM`. This unit does NOT change any tier**". "**Keep the names `lint_kg` and `lint_wiki`**". Out of scope, verbatim: "**Any tier change.**"; "**The contradiction engine, `cck:`, the semantic producer.**"; "**`get_entities` parity.**"; "**`deriveFindingId`, and any rule's `message` or `class`.**"; "**Documentation.**"; "**`eslint-baseline.json`.**". `packages/wiki/src/dimensions/coordinator.ts` sits at 399 of an enforced 399 `max-lines` (`eslint.config.mjs:275-277`): a line added there requires one deleted first, named in the task result.

S8. Gate of record and hygiene. The gate is `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`, captured numerically with no `tee`, with `TESTCONTAINERS_REUSE_ENABLE` and `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset; base population is 1112 passed files / 8012 passed tests at `8a7ebe89`. `pnpm exec tsc --noEmit` does NOT type-check `packages/llmwiki-kg`, so `typecheck:kg` and `typecheck:tests` (or `gates:static`) are what run. `pnpm run lint` is RED at base in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, not this unit's. `test/module-graph-crawl.test.ts` carries a wall-clock assertion that false-reds under 4-worker contention; if it is the only failure it is re-run alone before any red is reported, and it is never fixed here. `vendor-contract.test.ts` SKIPS without `TYPESAFE_API_KEY` and is UNVERIFIED, not passed.

## Tasks

T1. Author this feature document before the first source write. Specs S1-S8. Route: gentle-ai-worker. Surfaces: `odd/tasks/kg-medium-tier-completeness.md`. Commit: ff710a34
T2. Declare the rule->axis binding exhaustively over `RuleId`, covering `kg.relationship-unattributed-result` and `kg.ontology-acyclicity-undeclared`, with the pin. Specs S2, S4. Route: gentle-ai-worker. Surfaces: `packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.ts`, `packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.test.ts`, `packages/llmwiki-kg/ts/src/core/rdf/rules.ts`. Commit: 239f58df
T3. Declare in `lint_kg` which axes are not refolded and why, as data, with the pin. Specs S3, S4. Route: gentle-ai-worker. Surfaces: `packages/llmwiki-kg/ts/src/mcp/lint-kg.ts`, `packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts`, `packages/llmwiki-kg/ts/src/mcp/lint-kg-unrefolded.test.ts`. Commit: 3c48cb5f + e8bc93b4 — two slices, and they are not squashed because folding them would rewrite the sibling commit (`4ffc6aba`, T5) that sits between them. The first slice ships the declaration and the pins; the second adds the 5-line requirement that every declared axis states a reason.
T4. Declare the five total axis id constants — six records (A1a, A1b, A1c, A3, A4), because A4 serves one record per table (`/entities`, `/relationships`) — that cannot refuse, comment the two `?? {0,0}` type guards, and pin `measured-empty` as the reachable separator. The six-record count is pinned by a case asserting length 6 and a unique-id set. Specs S1, S4, S6. Route: gentle-ai-worker. Surfaces: `packages/llmwiki-kg/ts/src/core/health/attribution.ts`, `packages/llmwiki-kg/ts/src/core/health/endpoint-integrity.ts`, `packages/llmwiki-kg/ts/src/core/health/class-composition.ts`, `packages/llmwiki-kg/ts/src/core/health/total-axes.ts`, `packages/llmwiki-kg/ts/src/core/health/total-axes.test.ts`. Commit: 105f26e1
T5. Commit the regression pin for the `?? []` tolerance, RED proven by temporary local removal. Specs S5. Route: gentle-ai-worker. Surfaces: `packages/wiki/src/services/ingest/authority-lint-tolerance.test.ts`. Commit: 4ffc6aba
T5b. Reverse-RED for the second tolerance site (`service.ts:488`, the file authority), run locally to prove the pin separates the two sites; no commit, the removal is temporary only and both files are restored byte-identically. Specs S5. Route: gentle-ai-worker. Surfaces: none committed — temporary local edits at `packages/wiki/src/dimensions/coordinator.ts:1001` and `packages/wiki/src/services/ingest/service.ts:488` only, never staged. Commit: none
T6. Reconcile this document with what shipped: fill every `Commit:`, correct T4's record count, append the audit findings to `## Log`. Aggregate measured at `e8bc93b4` over `8a7ebe89..HEAD`: 13 files, 1205 insertions, 9 deletions, and no commit touches `eslint-baseline.json`, `package.json`, `pnpm-lock.yaml`, `docs/**`, `packages/foundation/**`, `coordinator.ts` or `ingest/service.ts`. Specs S1-S8. Route: gentle-ai-worker. Surfaces: `odd/tasks/kg-medium-tier-completeness.md`. Commit: a8c568b4
T7. Independent verification and the gate of record, carrying the static gates and focused suites S8 requires (the task originally drafted under the T6 id). Two parts, and only one of them is closed: part A, independent spec verification, is DONE and returned PASS on S1-S8 with mutation probes; part B, the gate of record and the static gates, is PENDING and runs after this commit — it is not recorded here as done. Specs S1-S8. Route: gentle-ai-verify. Surfaces: none. Commit: none
T8. Close the two residual holes the independent verifier named: pin the binding against the rule constants' own modules, and pin `UNREFOLDED_AXES` against its three imported ids; also correct the builder citation in the module's own prose. Specs S2, S3, S4. Route: gentle-ai-worker. Surfaces: `packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.test.ts`, `packages/llmwiki-kg/ts/src/mcp/lint-kg-unrefolded.test.ts`, `packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.ts`. Commit: 07caa970
T9. Name the builder's FUNCTION inside the `kg.relationship-unattributed-result` reason string, whose citation named `core/rdf/rules.ts:126-131` — the builder's JSDoc block — while `unattributedResultFinding` begins at `:132`; audit T8's disclosed attempt to edit that file as a no-op; and reconcile this document with T8 and T9. Specs S2, S4. Route: gentle-ai-worker. Surfaces: `packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.ts`, `odd/tasks/kg-medium-tier-completeness.md`. Commit: d050daf1

## Log

L1 — Manager assignment, verbatim (operative content):
  "**Four health axes can NEVER report "not measured".**" … "**So their green cannot distinguish
  "measured and clean" from "never evaluated"**" · "**`kg.relationship-unattributed-result` has NO
  axis at all.**" · "**MCP `lint_kg` refolds six axes but travels `A7`/`A11` unfiltered**" ·
  "**Each gap needs a test that fails on the current behaviour and passes after** — observe RED
  before the fix." · "**Also add the missing regression pin for the `?? []` tolerance fix shipped in
  `8a7ebe89`**" · OUT OF SCOPE: "Any tier change", "the contradiction engine, `cck:`, the semantic
  producer", "`get_entities` parity", "`deriveFindingId`, and any rule's `message` or `class`",
  "Documentation", "`eslint-baseline.json`", "Keep the names `lint_kg` and `lint_wiki`".
L2 — Refutation of gap 1 (this unit, measured at head): `report.ts:70-78` has no partial-failure
  path, so an unmeasured A1a/A1b/A3/A4 has no representation; `measured-empty` is the reachable
  separator. A refusal branch would be dead code. Manager accepted: "**Your decision is correct, and
  my gap 1 was wrong. Take the declared-exclusion route. Do not add a refusal branch.**"
L3 — Second axis-less rule found while verifying gap 2: `kg.ontology-acyclicity-undeclared`
  (`type-consistency.ts:92`, emitted `:241`, in `RuleId`/`RULE_ANCHORS`) is filtered by no axis
  either. Added to T2's scope rather than filed as a separate unit, because the pin for S2 cannot be
  written honestly while one of the two absences stays undeclared.
L4 — T4 scope deviation, measured: `A5` and `A6` also cannot refuse —
  `core/lint/orphan-entity-axis.ts:33` and `core/lint/missing-relation-axis.ts:53` import only
  `measuredAxis` — so the declaration was scoped to S1's five ids and the test asserts over the
  report's non-lint prefix. Declaring A5/A6 is a named follow-up, not silently dropped: it needs
  `core/lint/`, which is outside S1.
L5 — T2 sharpened S2's second rule: `kg.ontology-acyclicity-undeclared`
  (`core/lint/type-consistency.ts:92`, emitted `:241`) fires only while the declaration names no
  acyclic relationship type — exactly the condition `A10` already refuses under
  (`core/lint/cycle-axis.ts:122-124`, `NO_ACYCLIC_TYPE_REASON`). Its absence is a proven
  non-duplication, not a taste call.
L6 — T3 refuted a claim in its own task text: the pins CANNOT detect "someone refolds `A7` and
  leaves the declaration lying", because `A7` is an unconditional `refusedAxis`
  (`core/lint/duplicate-entity-axis.ts:54-56`) and refolding an unconditional refusal yields a
  byte-identical record (`mcp/lint-kg.ts:231`), invisible to any behavioural test. What they do
  catch: a served record left undeclared, a declaration naming an unserved record, a refold that
  changes a declared record, and a declared record whose items name findings. The rest of the guard
  is the total `Record` type, exercised by `typecheck:kg`.
L7 — S5's pin is non-vacuous on both sites, proven in reverse. Row authority: deleting ` ?? []` at
  `coordinator.ts:1001` does not compile (`TS2345`), so the pre-fix behaviour had to be reproduced
  with a cast, which failed with `TypeError: Cannot read properties of undefined (reading 'map')` at
  `coordinator.ts:1019`. File authority: removing only the token at `service.ts:488` failed the same
  way while the row case stayed green in the same run — `1 failed | 1 passed`, which is the proof
  the two cases separate two sites. Both files restored byte-identically (`coordinator.ts` blob
  `c9b442d1`, `service.ts` blob `38cd0005`). Note for a future reader: at `service.ts:488` the
  tolerance is invisible to the type system, because `threatClassifierOf` (`:671-672`) already
  declares a non-optional return, which is why the pin had to be behavioural.
L8 — Commit-topology incident, audited: T3's `--amend` swept T5's staged file into a rewrite of
  `4ffc6aba` (`53f2b32e`). T3 restored the original object and committed its own 5 lines
  separately. A read-only audit confirmed: `53f2b32e` is reachable from no ref
  (`git merge-base --is-ancestor 53f2b32e HEAD` exit 1; `git rev-list HEAD` count 0); `4ffc6aba`
  holds exactly the one 129-line file whose blob at HEAD is byte-identical (`509ccadd`); `53f2b32e`
  and `e8bc93b4` carry identical trees (`f69f7f9f`); the 5-line block occurs once at HEAD; history
  is linear with no duplicate subject. Nothing lost, nothing duplicated. Topology deliberately left
  unsquashed.
L9 — Process defect, ours: two writers ran in ONE worktree, and T5's temporary RED state broke T3's
  `@repo/wiki` dts build mid-run (the suite's `globalSetup` builds `dist` and cannot tolerate
  another writer's mid-RED tree). No corruption; both recovered. Temporary-RED probes must serialize
  across units sharing a worktree.
L10 — Environment fact for the gate: an accidental `corepack pnpm exec eslint` invocation during T1
  resolved pnpm 11.5.0 and ran a full install, rewriting this worktree's `node_modules`. Lockfile
  and tracked files unchanged (`git status` clean throughout). If the gate's population differs from
  base, re-install with `corepack pnpm install --frozen-lockfile` before concluding anything about
  the change.
L11 — Bookkeeping in this slice: the T6 handoff asked for `T5b`/`T6`/`T7` task lines while a T6
  (static gates, S8) and a T7 (verification, S1-S8) were already drafted here. The T6 id was
  reassigned to this reconciliation and the static-gates task folded into T7, so no drafted task
  line was dropped and no task id names two tasks.
L12 — T8 closed two residual holes an independent verifier named, and that verifier's probes were
  reproduced by the implementer: commenting out `[KG_TYPE_UNUSED_RULE]` in `RULE_AXIS_BINDING` failed
  only the new case (the pre-existing `RULE_ANCHORS` case stayed skipped — that is the blind spot,
  since `RuleId` is a hand-written union and a new rule constant could stay out of both registries in
  agreement); commenting out `[DUPLICATE_ENTITY_AXIS]` in `UNREFOLDED_AXES` failed only the new case.
  Both restored byte-identically (`cmp`), verified before commit. A rule constant minted in a rule
  module can no longer reach neither registry in silence.
L13 — Citation accuracy, twice over: the verifier found the unattributed builder cited as
  `core/rdf/rules.ts:126-131` (its JSDoc) while the function is `:132`; T8 corrected the comment, and
  this slice corrects the same range inside the reason STRING of `RULE_AXIS_BINDING`, because a
  declaration whose purpose is honest declaration must not carry a line number that names prose
  instead of code. Verified after T8's disclosure that its first edit attempt against
  `core/rdf/rules.ts` — outside that task's surface — wrote nothing: `git diff --stat
  239f58df..HEAD -- packages/llmwiki-kg/ts/src/core/rdf/rules.ts` is empty and that commit range
  lists nothing for the path. Positive control that the path filter itself works: `git log --oneline
  -3 -- packages/llmwiki-kg/ts/src/core/rdf/rules.ts` names `239f58df` as the last commit to touch
  that file, so an empty range means "untouched after 239f58df", not "wrong path".
L14 — Integration is merge, not rebase, and it produced `908f9f0723ac7f9b69315dec0f95a40f6647d57b`
  as a merge commit on this branch (parents `d050daf1` and `2df5cbd8`, the local `main` tip). Herdsman
  refuses divergent integration, so the merge commit has to live on this branch, and a rebase would
  have staled all nine documented SHAs above. The nine recorded SHAs are still the live ones:
  `git rev-list --count main..HEAD` is 10 (the nine plus the merge) and every one of
  `ff710a34`, `239f58df`, `3c48cb5f`, `e8bc93b4`, `105f26e1`, `4ffc6aba`, `a8c568b4`, `07caa970`,
  `d050daf1` still resolves via `git rev-parse --verify`.
L15 — Second and final integration, also a merge and never a rebase, producing
  `dcbb019efcc540410f7105412624b64596faff57` with parents `9bb11152` (this branch) and
  `2285c042d8820b4957aef797b4a4bea5c96dc3e3` (`main`, settled at that commit for this merge and not
  moving again). The two sides touched disjoint path sets — the intersection of this branch's and
  main's changed paths is empty — so the merge resolved with no hunk contested. L14's `2df5cbd8` is
  main's tip AS OF THE FIRST MERGE ONLY. L14 is left exactly as written, because a Log records the
  state it observed at the moment it was written; rewriting it to point at the later tip would make
  the record lie about when it was written, which is a worse defect than a superseded commit id.
