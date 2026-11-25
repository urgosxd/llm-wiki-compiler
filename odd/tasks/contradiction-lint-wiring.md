# Contradiction lint wiring — the engine reports a HIGH lint finding on the ingest path
Branch `feat/contradiction-lint-wiring`, base `6cefc32e`. Status: T1–T5 implemented and verified, uncommitted (parent commits).

## Specs

**S1.** "A user ingests. The KG dimension compiles. The linter runs AUTOMATICALLY as part of that and reports whether there are HIGH problems or only MEDIUM."

**S2.** "To decide, the linter runs the semantic contradiction engine ON TOP OF THE GRAPH DIFF, and to save cost it feeds the engine ONLY the diff the compilation produced. The engine keeps its own algorithm - its input is the graph diff, not merely pairs of data."

**S3.** "Tier HIGH arrives by an explicit tier on its own rule, like kg.relationship-cycle at graph-cycles.ts:129. Do NOT widen threatForSeverity, do NOT add a HIGH arm." and "Do not change any existing rule's tier."

**S4.** "JEV unconfigured: rule ABSENT, zero HTTP calls, lint succeeds."

**S5.** "Wiki never produces a contradiction finding and never HIGH." and "No StackId default; it is a parameter."

**S6.** "Stable finding id across two runs over the same input."

## Tasks

- T1 (S2, S5) — DB-backed `RelationshipEdgeSource` in `core/contradiction/neighbourhood-on-transaction.ts`, exported from the barrel. Route: inline. Commit: pending. Verified by `neighbourhood-on-transaction.test.ts`.
- T2 (S1, S3, S6) — `core/lint/semantic-contradiction.ts`: the engine's assessments projected into `KgFinding`s with an explicit HIGH threat at line 131, ids from `stampFindingIds`. Route: inline. Commit: pending. Verified by `semantic-contradiction.test.ts` and `rule-tier-census.test.ts`.
- T3 (S1, S2) — invocation at `routes/ingest/compile-chunks.ts:337-338` (`compileFindings`, defined at :382): the change set from the compile's own `prepared`, composed into the findings read the verdict gate already performs. Route: inline. Commit: pending. Verified by `compile-contradiction-verdict.test.ts` (a real compile refuses the document as HIGH).
- T4 (S4) — unconfigured JEV costs nothing: `core/lint/contradiction-runtime.ts` answers `undefined` positively, and the rule answers `[]` before retrieval or client construction. Route: inline. Commit: pending.
- T5 (S5) — wiki safety is structural (`lintKgStack` unchanged) and proven by `contradiction-wiki-path.test.ts`, whose finding scan is paired with a type-level assertion that `lintKgStack` takes exactly `[Database, string]`, and by `contradiction-wiki-path-configured.test.ts`, which configures the engine and a vendor recorder and still reads silence (L3). Route: inline. Commit: pending. Verified by `contradiction-wiki-path.test.ts` and `contradiction-wiki-path-configured.test.ts`.

## Log

L1 (user, verbatim):

"A user ingests. The KG dimension compiles. The linter runs AUTOMATICALLY as part of that and reports whether there are HIGH problems or only MEDIUM. To decide, the linter runs the semantic contradiction engine ON TOP OF THE GRAPH DIFF, and to save cost it feeds the engine ONLY the diff the compilation produced. The engine keeps its own algorithm - its input is the graph diff, not merely pairs of data."
Constraints: (1) Tier HIGH arrives by an explicit tier on its own rule, like kg.relationship-cycle at graph-cycles.ts:129. Do NOT widen threatForSeverity, do NOT add a HIGH arm. (2) JEV unconfigured: rule ABSENT, zero HTTP calls, lint succeeds. (3) Wiki never produces a contradiction finding and never HIGH. (4) No StackId default; it is a parameter. (5) Stable finding id across two runs over the same input. (6) Do not change any existing rule's tier.

L2 (evidence, this unit): 16 focused tests green across five files (17 after L3); `tsc --noEmit`, `typecheck:kg`, `typecheck:tests` exit 0; `pnpm run lint` exit 0 with the triple 554/393/420 unchanged; an end-to-end compile over two extracted `cita` edges refuses the document with `kg.semantic-contradiction` / `HIGH` as the sole cause, and the same compile with JEV unconfigured yields an evaluated `proceed`. The census turns every rule's row into an expression of the constants that rule's own module EXPORTS and its builder CONSUMES, so no row is a literal: all nine are read from the code that emits them, and moving any of the nine severity/tier/threat constants fails it — proved by mutation, recorded in L3.

L3 (correction and verifier evidence): the sentence L2 carried before this entry — "The census is observed for seven of the nine rules and pinned as literals for `kg.missing-relation` and `kg.relationship-unattributed-result`" — was WRONG, and the independent verifier proved it wrong against the delivered tree. It described the state before the extraction pass: `missing-relation.ts:72-83` and `rdf/rules.ts:149-159` now EXPORT `KG_MISSING_RELATION_{SEVERITY,TIER,THREAT}` and `KG_RELATIONSHIP_UNATTRIBUTED_{SEVERITY,TIER,THREAT}`, their builders consume those symbols (`missing-relation.ts:292-305`, `rdf/rules.ts:177-189`), and the census reads them through `missingRelationFinding` and `unattributedResultFinding` (`rule-tier-census.test.ts:317-329`). All nine rows are read from code; none is a pinned literal. The verifier's mutation probes, run in a scratch copy and reverted:

- `KG_MISSING_RELATION_TIER="provider-judgement"` → census FAILS: `expected [ 7, 2, +0 ] to deeply equal [ 8, 1, +0 ]`, exit 1.
- `KG_RELATIONSHIP_UNATTRIBUTED_TIER="derived-view"` → census FAILS: `expected [ 7, 1, 1 ] to deeply equal [ 8, 1, +0 ]`, exit 1.
- deleting `threat: "HIGH"` from `semantic-contradiction.ts` → 3 failures (`[1,4,4] to equal [2,3,4]`, `undefined to be 'HIGH'`), exit 1.

The same verifier found two REAL discriminating-power gaps in the tests above, both closed here, and both proved by a temporary mutation reverted byte-identically (`md5sum -c` clean):

- The wiki case ran with the engine UNCONFIGURED, so it would have passed had the rule been registered inside `lintKgStack` — an unconfigured rule answers `[]` everywhere. Closed two ways: a type-level assertion that `lintKgStack`'s parameters are exactly `[Database, string]` (`contradiction-wiki-path.test.ts:66`; adding a third parameter produced `TS2322`/`TS2344 … exceeds baseline 0`, exit 1), and `contradiction-wiki-path-configured.test.ts`, which configures the engine in the environment, records `fetch`, stores a colliding graph, and asserts that the SAME graph makes the engine itself report a `HIGH` contradiction through the direct call while the wiki's own read issues zero requests and reports neither. Under a temporary wiring of the rule into `lintKgStack` that case FAILED: `expected [] to deeply equal [ "https://api.typesafe.ai/v1/systemone" ]`.
- The compile-level unconfigured case counted nothing. It now reads the extraction harness's request record: the compile's own extraction is present (the recorder is alive) and no entry ends with `JEV_SYSTEM_ONE_PATH` (zero System One calls). Under a temporary vendor call injected on the compile path it FAILED: `expected [ { body: {}, url: "https://api.typesafe.ai/v1/systemone" } ] to deeply equal []`.

Current state after those additions: 17 focused tests green across five files (`semantic-contradiction.test.ts` 5, `rule-tier-census.test.ts` 5, `contradiction-wiki-path.test.ts` 3, `contradiction-wiki-path-configured.test.ts` 2, `compile-contradiction-verdict.test.ts` 2); `typecheck:kg` 589 files / 0 diagnostics; `typecheck:tests` 234 baseline diagnostics, no regression.
