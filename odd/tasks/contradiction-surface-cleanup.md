# Contradiction surface cleanup

Stop the tree claiming a contradiction engine the wiki does not have. Decision taken: **declare the
KG channel, delete nothing** — no test is removed by this unit. Gate is the deliverable; push and
merge are not ours.

## Specs

**S1 — the stale claim is corrected where it is made.** `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:104-108`
currently asserts *"no production KG rule declares a `HIGH` threat, so every finding shipped today is
`MEDIUM`, nothing blocks"* and *"The first production producer is the contradiction engine."* Both are
false since `952b5e40`: `graph-cycles.ts:129` emits `threat: "HIGH"` and is reachable from
`lint-stack.ts:136` (`detectGraphCycles`). Replace `:104-108` with what is now true, keeping the
still-true `:100-103` ("ONLY `HIGH` REFUSES") intact. The same falsified claim appears at
`test/lint-threat-blocking.test.ts:19-20` (*"No production rule produces a HIGH threat (S3, S11) ... the
first production producer is the contradiction engine, which does not exist."*) and is corrected the
same way. No test is added for a comment: a comment needs no pin.

**S2 — the wiki contradiction surface is DECLARED, not removed.** The field `contradiction` on
`LintResult` (`packages/wiki/src/linter/types.ts:72`), the adapter
`packages/wiki/src/linter/contradiction-key.ts` (`contradictionKey:96`, `resolutionKey:112`,
`evidenceFingerprint:137`), and the `resolutionKeyOf` guard (`packages/wiki/src/dimensions/review-hold.ts:199-202`)
stay, and are marked in code for what they are: **the channel by which a KG-origin contradiction
finding would reach the wiki-side resolution machinery — enabled for KG by the directive below, and
which the wiki dimension must never fill (S4).** **The channel is unbuilt in BOTH halves: there is no
producer AND no transport.** No producer, because there is no pair source (S3). No transport either:
`portFindings` (`packages/wiki/src/dimensions/kg/index.ts:870-877`) copies only `rule`, `severity`,
`file`, `message` and `threat`, and never `contradiction` —
`grep -rn contradiction packages/wiki/src/dimensions/kg/` returns nothing. Both halves belong to the
separate pair-source feature, not to this cleanup (L7). The declaration must also state why deletion was rejected: it would foreclose the
enabled-for-KG path and remove the only proof that a KG-origin finding resolves on a `cck:` key.
`evidenceFingerprint` is LIVE (`acceptance-store.ts:216` compares fingerprints for staleness) and must
not be touched or deleted. The fixtures stay untouched: `resolution-hold.test.ts` (437 lines) and
`pending-store.test.ts` (its `:102, :117, :137, :249` are `cck:` literals proving a stored record
validates, which is live behaviour).

**S3 — the `semantic` engine's status is stated where a reader will see it.** At the engine's own
in-code documentation (and at the type it produces, where one is identifiable): the `semantic` engine
has **no production producer, and the reason is specific — there is no pair source.**
`assessPairWithCache` (`core/registry/assessment-cache.ts:496`) has exactly two callers, both tests;
`semantic_assessment_cache` (`db/schema.sql:827`) has no production writer or reader; and
`core-index.ts:269-274` states the boundary in words: *"pairs come from the caller."* No pair source
is built. No `docs/` file is edited.

**S4 — a regression pin that a contradiction finding cannot be minted from a wiki origin.** A test
must fail if anyone later makes the wiki dimension produce a `contradiction` field or a `cck:`-keyed
finding. It runs the public wiki lint entry point (`lint` at `packages/wiki/src/linter/index.ts:496`)
over a fixture and asserts, for every result: `contradiction === undefined`, and
`resolutionKeyOf(stackId, stamped) === stamped.id` — i.e. every wiki-origin finding resolves on its
`wf:` id, never on a `cck:` key. Proven to bite by a temporary mutation observed RED and reverted.

## Tasks

- T1 — S1: correct both stale comments (`lint-stack.ts:104-108`, `test/lint-threat-blocking.test.ts:19-20`). Route: worker. Commit: `da800434`.
- T2 — S2: declare the KG channel at `types.ts`, `contradiction-key.ts`, `review-hold.ts`. Route: worker. Commit: `da800434`.
- T3 — S3: declare the `semantic` engine's no-pair-source status in its in-code documentation. Route: worker. Commit: `da800434, 61d2759a`.
- T4 — S4: add the wiki-origin exclusion pin and prove it RED under a reverted mutation. Route: worker. Commit: `da800434`.
- T5 — typechecks, focused tests, work-unit commit, then the independent gate. Route: verify. Commit: pending.
- T6 — S3/S1 extension: correct the false comment sites the verifier named (`assess.ts`, `types.ts`, `coordinator.ts`, `lint-verdict.test.ts`) and add the S2 durability probe. Route: worker. Commit: `c0ee8c19`.
- T7 — S4 extension: guard the `classifyDocumentThreats` path against minting a contradiction or a `HIGH` threat, and correct the overstatement in `coordinator.ts`. Route: worker. Commit: pending.

## Log

- **L1** (user, verbatim): "Motor de contradicciones son para errores HIGH por ende desabilitado para wiki, y habilitado para KG, en KG el linter es que hace de graph health igual el linter de wiki hace eso entonces manten esos nombres"
- **L2** (decision): read as — contradictions are `HIGH`; only `HIGH` blocks (`BLOCKING_DIMENSIONS = ["kg"]`, `coordinator.ts:157`); therefore disabled for wiki, enabled for KG; keep the tool names `lint_kg` (`mcp/tools.ts:394`) and `lint_wiki` (`wiki-read-tools.ts:372`).
- **L3** (evidence, audit `result:contradiction-evidence-audit#1`): no production code sets `LintResult.contradiction` — the only two sites that do are tests (`resolution-hold.test.ts:181`, `review-hold.test.ts:80`). The engine is already KG-side; `cck:`/`ev1:` already live in `packages/foundation/src/contradiction-key.ts:50,56`. Nothing moves.
- **L4** (decision, delete-vs-declare): **declare**. `LintResult.contradiction` is the KG→wiki port channel (`dimensions/kg/index.ts:870-877`); no rule fills it yet only because there is no pair source. Deleting the field, the adapter and the fixtures would foreclose the enabled-for-KG path and remove the only proof the KG-origin channel resolves on `cck:` — for zero behaviour change, since nothing produces the field. Consequence: **this unit deletes no test.**
- **L5** (evidence): `resolution-hold.test.ts` is already 437 lines, over the 400 limit; no lines are added to it.
- **L6** (correction, evidence `result:contradiction-cleanup-writer#1`): the Lead's task brief and **L4** claimed `portFindings` (`dimensions/kg/index.ts:870-877`) carries `contradiction` as the KG→wiki port channel, while the document's own **S2** was merely incomplete — it named no transport at all, which implies one exists. It does not — the port copies rule/severity/file/message/threat only, and no `contradiction` reference exists anywhere under `packages/wiki/src/dimensions/kg/`. The channel has no transport as well as no producer. The implementer refused to write the false claim into code; this document is corrected to match.
- **L7** (decision): the delete-vs-declare decision of L4 is unchanged by L6. A missing transport strengthens the case for declaring rather than deleting: the surface is the intended destination of a KG-origin finding, and building the transport belongs to the separate pair-source feature, not to a cleanup.
- **L8** (correction, commit `61d2759a`): L6's attribution clause was corrected. It named S2 as the site that claimed `portFindings` carries `contradiction`; S2 never made that claim — L4 does, at `dimensions/kg/index.ts:870-877` — so a reader who checked S2, found no such claim and saw no falsehood was entitled to dismiss L6 and the correction it records. **L4 is left byte-intact**: this Log is append-only and L6 is what records the correction, not a rewrite of the decision it corrects. L6 now names the Lead's task brief and L4 as the true sites and still records that the implementer refused to write the claim into code. Tasks records T3 as spanning `da800434, 61d2759a`. No source file, no test and no behaviour changed by this commit: the diff is this document only.
- **L9** (evidence, verifier `result:contradiction-independent-gate#1`): first gate run RED on the sole known false-red — `test/module-graph-crawl.test.ts` wall-clock (`CRAWL_BUDGET_MS = 30_000`), 62194 ms under contention, passing 6/6 when run alone; no other failure. S1, S2, S4 PASS. S3 FAIL: `assess.ts` prose implied the cache path reaches the engine; it does not. Also named: a wiki-side contradiction engine asserted in `coordinator.ts:161-163` and the falsified HIGH claim in `lint-verdict.test.ts:16`.
- **L10** (decision): the three false comment sites and the S3 prose defect are corrected in this unit. Rationale: the unit's objective is that the tree stop claiming a contradiction engine the wiki does not have, and `coordinator.ts` is the file that defines blocking — the strongest remaining instance. Tiers unchanged: `A10`/`A8` stay `MEDIUM`, `kg.relationship-cycle` stays the only `HIGH`, `BLOCKING_DIMENSIONS` still `["kg"]`.
- **L11** (evidence, verifier `result:contradiction-regate#1`): re-gate GREEN — 1113 files / 8015 tests passed, 0 failed, 1 successful, crawl passing inside the full run; S1-S4 all PASS. Two advisories remained: `coordinator.ts` overstated `classifyDocumentThreats` as "the wiki linter itself" when it runs one rule (`checkPageMalformedCitations`), and S4's pin covered only the `lint` path, leaving the classifier path unguarded.
- **L12** (decision): both advisories are closed here rather than deferred. The overstatement is our own regression against the unit's objective, and the classifier path is a wiki origin in the sense S4 names, so an unguarded second path would leave the exclusion half-pinned. No tier, severity, export or `BLOCKING_DIMENSIONS` value changes.
