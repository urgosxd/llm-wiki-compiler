# lint-threat-tiers

Two threat tiers for BOTH linters: MEDIUM (yellow, does not block) and HIGH (red, the ingest does not complete and a human review decides). Bases only: no production rule produces HIGH, no review store ships, and nothing new blocks on the day this lands.
Branch `feat/lint-threat-tiers`, base `7a4ca774`.

## Specs

S1. The vocabulary is the oracle's, not a third one. The threat axis carries exactly three values, quoted from `packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/SCHEMA.json:393-400`: `HIGH`, `MEDIUM`, `LOW`. The verdict decision vocabulary is `proceed`, `review`, `dismiss`, quoted from the same oracle's `README.md:525`. No new spelling is introduced for either.

S2. The axis is named `threat`, never `class`. `KgFinding` already carries `class` at `packages/llmwiki-kg/ts/src/core/lint/findings.ts:122` meaning entity/identity class, beside `tier` at `:120`; a second `class` would shadow a live field in one of the two dimensions.

S3. `threat` is STORED on the finding beside `severity`, and one constructor fills the default: `info` -> `LOW`, `warning` -> `MEDIUM`, `error` -> `MEDIUM`. `HIGH` is reachable only by a rule that declares it explicitly. The reason is measured, not stylistic: deriving `HIGH` from `error` would make every shipped wiki `error` rule red and blocking on the day the mechanism lands - broken wikilink (`packages/wiki/src/linter/rules.ts:100`), broken citation (`packages/wiki/src/linter/rules-citations.ts:130,182,230`), duplicate concept (`packages/wiki/src/linter/rules.ts:230`) and the event-store integrity rules (`packages/wiki/src/linter/rules-events.ts:80,83,86,91,94,97,107`). A mechanism that changes four shipped rules' behaviour on arrival is not bases; it is a product decision smuggled into a foundation. **On the day this unit lands, nothing new blocks.**

S4. A verdict type lives in `@repo/foundation` and is PARAMETERISED over the dimension's own finding type: `{ decision: LintDecision; causes: readonly T[] }` where `LintDecision = "proceed" | "review" | "dismiss"`. It is parameterised because foundation may not name a dimension type (`packages/foundation/src/index.ts:23-24`), and because `packages/foundation/src/health-report.ts:18-22` records that the shared record "deliberately declares no `verdict`, no severity, no `direction`". Parameterisation is what keeps that sentence true while still carrying a verdict. A blocked verdict names its cause: `decision: "review"` with an empty `causes` array is not a verdict and must not typecheck as one by convention - it is rejected at construction.

S5. In this unit a lint run produces only two decisions: `proceed` (no `HIGH` threat among the findings) and `review` (at least one `HIGH` threat). `dismiss` is declared and has NO producer until the review store exists (see Deferred). It is recorded as unproduced, never aliased onto `review`.

S6. The linter classifies; the ingest enforces. In the wiki dimension the enforcement point is the row-backed ingest chokepoint `packages/wiki/src/dimensions/coordinator.ts:613-641` - `prepareEveryDimension` before `commitOrReport`. A `review` verdict there makes the ingest NOT complete and writes nothing; the abort reuses the existing rollback path at `packages/wiki/src/dimensions/coordinator.ts:471-492` (`IngestDimensionFailure`, prepared writes discarded) rather than adding a second refusal mechanism.

Exact emitted string, declared once as the single constant for it:
```text
ingest blocked: a high threat requires human review
```

S7. In the KG dimension the verdict is COMPUTED and NOT ENFORCED, and this record says so out loud. `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:266` commits entities and relationships (`prepareIngest`) before classification at `:271-285` (`persistClassification`), so a refusal at `finishCompile` would leave graph rows committed and "the ingest does not complete" would be a lie in that dimension while true in the other. Moving that earliest commit is its own unit. A test pins that nothing on the KG ingest path reads the verdict.

S8. The linter never writes. No `--fix`, no correction path, no repair flag, no hidden normalisation. Blocking is not writing: `test/lint-report-only.test.ts` (negative control at `:376`) stays green, and `test/lint-gate-invisibility.test.ts` continues to prove no lint path reaches an exit status.

S9. The reversal, recorded rather than edited quietly. The wiki health lint shipped with the obligation that the entry point's status does NOT change because of its findings - `odd/tasks/wiki-health-lint.md:46-47` ("This linter reports and provably cannot fail a build.") and `docs/guides/sdk.mdx:226` ("A report cannot fail a build - the linter reports, and nothing gates on a finding."). This unit deliberately reverses the part that says nothing gates on a finding: a lint verdict can now refuse an ingest. The lint surface itself stays report-only; the ingest status is a different surface. The human's words are L2 and the reversing ruling is L3.

S10. Both dimensions stay wired through the declaration they already share, extended where it already lives. The two severity unions remain two declarations (`packages/wiki/src/linter/types.ts:9` inline, `packages/llmwiki-kg/ts/src/core/lint/findings.ts:83` named), held equal by the type test in `packages/api/src/kg-lint-shape-compatibility.test.ts:81-89`; the threat axis joins that pin. `wiki -> kg` and `kg -> wiki` stay forbidden both ways (`eslint.config.mjs:149-154`, `:173-178`). `@repo/api` is the home of the parity test, never of the type.

S11. The proof that `HIGH` blocks is a FIXTURE RULE that exists only in tests. No production rule is invented to make `HIGH` reachable - a rule invented to exercise a mechanism is a rule nobody asked for. The test asserts both halves: the ingest does NOT complete, and it writes NOTHING.

S12. Bounds. No review store, no persistence, no schema change, no new CLI flag, no `--fix`. The review store is `Risk: item 1` and it is deferred, not forgotten: with zero production `HIGH` rules nothing blocks, so nothing needs unblocking, and a store shipped before anything can block is a store with no writer and no test that matters.

## Tasks

T1. Create this feature document. Route: gentle-ai-worker. Commit: `docs(odd): track the lint threat tiers`.

T2. Threat taxonomy in both dimensions: `threat` stored on the wiki finding (`packages/wiki/src/linter/types.ts:9`) and on `KgFinding` (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:118`), values from S1, one constructor filling the S3 default. Route: gentle-ai-worker. Commit: `feat(lint): add the threat axis with MEDIUM as the error default`.

T3. Verdict type in `@repo/foundation` per S4-S5, plus the api parity extension per S10. Route: gentle-ai-worker. Commit: `feat(foundation): add the parameterised lint verdict`.

T4. Wiki enforcement at the `coordinator.ts:613-641` chokepoint per S6, with the S11 fixture rule and the writes-nothing assertion. Route: gentle-ai-worker. Commit: `feat(wiki): block the ingest on a review verdict`.

T5. KG verdict computed, not enforced per S7, with the test that pins the absence of enforcement. Route: gentle-ai-worker. Commit: `feat(kg): compute the lint verdict without enforcing it`.

T6. The report-only and gate-invisibility pins survive a path that can refuse, per S8. Route: gentle-ai-worker. Commit: `test(lint): keep the report-only pin green across a refusing path`.

T7. Gates - the six static gates separately, plus `pnpm run build`, under `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"` because the host default node is v22.23.2 against a declared `^24`. Route: gentle-ai-worker. Commit: none.

## Deferred

- **The human-review store.** Cut from this unit. Reason: S12 - with zero production `HIGH` rules nothing blocks, so nothing needs unblocking, and a store with no writer and no meaningful test is not bases. Sequencing to record: **bases (this unit) -> review store -> first `HIGH` producer (the contradiction engine)**.
- **A third review table keyed on two unrelated identities.** Rejected. The two identities are already different kinds of thing - a wiki document is `(stack_id, source_identity)` (`packages/wiki/src/dimensions/wiki/schema.sql:270-275,300`) and a KG entity is a generated `uuid` with a derived `(stack_id, identity_key)` (`packages/llmwiki-kg/db/schema.sql:135-136,523-525`) - and there are already two review stores (`wiki.review_candidates` at `migration_wiki_candidates.sql:33-37,100`; `backfeed_queue` with `pending|approved|rejected`, `reviewed_at`, `reviewed_by` at `db/schema.sql:290-291,329-338`). That divergence is named, not multiplied: the review store extends those two.
- **Deriving `HIGH` from `error`.** Rejected: it promotes four shipped wiki rules to blocking on arrival (S3).
- **Deriving a class from severity at all.** Rejected: it makes a future rule that needs a medium `error` inexpressible, and it is a stored field with extra steps.
- **Putting the verdict type in `@repo/api`.** Rejected: foundation is the shared home both dimensions already depend on (`packages/wiki/package.json:48`, `packages/llmwiki-kg/ts/package.json:41`) and it is absent from both forbidden pattern arrays; api is the home of the parity test.
- **Enforcing the KG verdict at `finishCompile`.** Rejected: the earliest commit precedes classification (S7), so the refusal would be a lie in that dimension.
- **A new `informational / medium / high` vocabulary.** Rejected: a code vocabulary invented beside a specification that already declares `HIGH|MEDIUM|LOW` and `proceed|review|dismiss` is how two vocabularies start disagreeing.
- **Naming the axis `class`.** Rejected: taken by `KgFinding.class` (S2).
- **A production rule that produces `HIGH`.** Rejected: a rule invented to exercise a mechanism is a rule nobody asked for (S11). The first production producer is the contradiction engine.

## Log

L1 (assignment). The Manager's Phase 1 brief for this branch, retained as evidence `evidence:project-brief#218`: measure first and stop for a design ruling before behaviour; five parts of "bases" (shared taxonomy, verdict type, linter classifies / ingest enforces, human review as state, both dimensions wired); the constraint that no production rule can produce a high threat today so the mechanism must be proven by a fixture rule; the report-only rule; and the two divergences that must not be hidden - zero production red rules and a named gap rather than a partial refusal presented as complete.

L2 (the human's requirement, verbatim). "The linter has two kinds of error: A threat of medium severity (yellow): it does NOT block the ingest from completing. A threat of high severity (red): the ingest does NOT complete, and a human review is requested, which decides whether the document passes or needs changes and therefore does not pass." And: "This applies to both the wiki and the KG. High-threat red will eventually be contradiction findings, which get their own engine - so this unit builds the bases of the structure, not the engine."

L3 (the reversing ruling). "Deriving `error -> high` would make every existing wiki `error` rule - broken wikilink, broken citation, duplicate concept, event-store integrity - red and blocking on the day the mechanism lands, a behaviour change to rules nobody asked to change and one no test would predict. So: stored on the finding, one constructor filling the default, and the default for `error` is medium, not high. `high` is reachable only by an explicit rule declaration. Consequence to state in the record: the day this lands, nothing new blocks."

L4 (Phase 1 evidence, accepted). Six answers measured with `path:line` quotes: (Q1) every severity consumer in both dimensions, including the `aggregateRules` predicate `packages/wiki/src/linter/cache.ts:143-145`, the parity goldens, the MCP descriptions, and the absence of any `outputSchema`; (Q2) nothing in either dimension treats `error` as blocking, and no KG rule ships `error` at all (`docs/kg-mcp.md:253`); (Q3) `@repo/foundation` is the only shared home; (Q4) the two document identities are not the same kind of thing and there are already two review stores; (Q5) the wiki has two ingest completion points and the KG has three commits plus the backfeed write, with the KG's earliest commit before classification; (Q6) no existing finding means "must not be ingested" - no ingest or compile path calls the linter at all.

L5 (premises corrected). The brief's "the new axis is the `class`" collides with a live KG field; the taxonomy is not declared once today but twice, pinned by an api type test; "three files import both dimensions" holds only when counting `import`/`export ... from` statements (a specifier grep returns 8 because comments name the specifier); api is the home of the parity test, not of the type; "the single point where a verdict could refuse" is false in both dimensions; "a review store keyed on two unrelated identities is two stores" is already the status quo; and deriving was rejected for the reason in L3.

L6 (environment). `node_modules` was absent at session start and the install is green: `corepack pnpm install --frozen-lockfile` exit 0, `node_modules` is a pnpm tree (`.pnpm` present, no `.package-lock.json`), all four `@repo/*` links resolve, `pnpm-lock.yaml` untouched, `git status --short` empty. Host node is v22.23.2 against a declared `^24`, so every gate runs under `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. **No gate has been run in this feature yet: all are unrun, none are green.**
