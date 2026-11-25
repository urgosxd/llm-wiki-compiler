# kg-cycle-tier

Feature: decide, by the human's own criterion, whether `kg.relationship-cycle` keeps the `HIGH`
threat or moves to `MEDIUM`, and apply the outcome. Branch `fix/kg-cycle-tier`. Base commit
`fd0f7ae506a5d2aa714c5e83fa00883b7b60d448`.

## Specs

**S1 — The human's criterion, verbatim (Spanish, unchanged):**

> si KG.relationship-cycle es un criterio que hace inviable el grafo dejalo en HIGH pero si es tolerable debe ir en MEDIUM

**S2 — The operational definition of VIABLE, verbatim:**

> UNVIABLE = some computation ASSUMES acyclicity of the types in `acyclicRelationshipTypes` and would give a wrong answer, an infinite loop, or an exception; TOLERABLE = nothing depends on it beyond being reported.

**S3 — The demotion.** `kg.relationship-cycle` findings must carry threat `MEDIUM`, not `HIGH`.

**S4 — The ingest consequence.** A cycle alone must no longer produce a `review` verdict and
therefore no longer produce HTTP 409; some other existing HIGH finding must still produce 409.

**S5 — The written rationale.** This document quotes S1 and states the negative evidence that
justified the demotion: the consumer set of `acyclicRelationshipTypes` and of cycle detection, each
one shown to merely report rather than to drive a traversal, an ordering, a rollup, a recursion or a
cache key.

## Tasks

- **T1** — S1, S2, S5. This document: the criterion quoted, the operational definition quoted, the consumer set recorded with the failure mode each one does NOT have. No commit (documentation of the decision, carried by the unit). **Done** — S1 and S2 are quoted verbatim in `## Specs`, and the consumer table with the failure mode each entry does NOT have is L2. Commit: 3df291b89e25cb406152b0c2d85cd090ab968dda
- **T2** — S3. `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts`: the finding's threat literal becomes `MEDIUM`; the pre-existing assertions that pin `HIGH` are updated in the same unit. **Done** — the literal at `graph-cycles.ts:129` reads `threat: "MEDIUM"` (line count unchanged), and every assertion that pinned the old tier was rewritten to the new truth instead of deleted (L4). Observed through the public surfaces: `mcp/lint-kg.test.ts` serves `MEDIUM` over real rows (11 passed), `routes/ingest/verdict-gate.test.ts` reads the shipped value off the constructor (5 passed). Commit: 3df291b89e25cb406152b0c2d85cd090ab968dda
- **T3** — S4. Pin A (`core/lint/graph-cycles.test.ts`): a cycle over a declared acyclic type yields threat exactly `MEDIUM`, through the detector over stored rows. Pin B (`packages/wiki/src/dimensions/ingest-verdict-cycle.test.ts`): a cycle-only KG finding set is committed, not refused, while a different HIGH finding still refuses. **Done** — both pinning suites are green on their own merits, run together in one `./node_modules/.bin/vitest run … --maxWorkers=2` invocation: `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.test.ts` 3 passed and `packages/wiki/src/dimensions/ingest-verdict-cycle.test.ts` 3 passed, inside the 31-file/169-test gate run recorded in L5. Commit: 3df291b89e25cb406152b0c2d85cd090ab968dda

## Log

**L1** — The human's request, verbatim as forwarded by the Lead in the project brief:

---
## The human's criterion, verbatim
'si KG.relationship-cycle es un criterio que hace inviable el grafo dejalo en HIGH pero si es tolerable debe ir en MEDIUM' - if the cycle criterion makes the graph unviable, keep it HIGH; if it is tolerable, move it to MEDIUM.

## What that means operationally - answer this, not the general question
A cycle is UNVIABLE if some computation in this codebase ASSUMES the acyclicity of the types declared in acyclicRelationshipTypes and would produce a wrong answer, an infinite loop, or an exception when that assumption is violated. A cycle is TOLERABLE if nothing depends on it beyond being reported.
Concretely: find every consumer of acyclicRelationshipTypes and of cycle detection - core/ontology.ts:104 (parsed :365, populated :510), core/rdf/cycle-detection.ts:182,226, core/lint/cycle-axis.ts:122, core/lint/graph-cycles.ts:153, core/lint/type-consistency.ts:265 - and for EACH one say what it does with the answer: does it merely report, or does it drive a traversal, an ordering, a rollup, a recursion, or a cache key?
Then search wider for anything that would break: recursive CTEs, topological sorts, parent/child or hierarchy traversal, depth computation, ancestor/descendant queries, path building over relationships in routes/ or core/. Cite path:line for each and state whether a cycle would make it wrong, loop, or throw.

## Then apply the rule
- If ANY consumer would be made wrong/looping/throwing by a cycle -> **KEEP HIGH**, change nothing, and record the named consumer and the failure mode as the justification. That is a complete outcome.
- If NONE would -> **DEMOTE to MEDIUM**, and this is a behaviour change that must be proven: it deblocks ingest for cycles, because HIGH -> lint-verdict.ts:117 -> 'review' -> BLOCKING_DIMENSIONS=['kg'] -> HTTP 409.
---

**L2** — The decision, recorded with the negative evidence it rests on. Two verification rounds
produced the consumer set below, and every consumer reports rather than computes:

| Consumer | What it does with acyclicity | Breaks on a cycle? | Evidence |
| --- | --- | --- | --- |
| `core/ontology.ts:104`, parsed by `readAcyclicTypes` `:360-373`, populated `:510` | Stores the declared axiom on the loaded ontology; `:366` requires the names to be a subset of `relationshipTypes`, `:368-370` throws otherwise, `:372` dedupes | No — validation of the DECLARATION, never of stored edges | `core/ontology.ts:360-373` |
| `core/rdf/cycle-detection.ts:182`, `:226` in `adjacencyOf` `:223` | Reads the declaration to decide which of a type's edges to walk; it only COLLECTS cycles | No — the traversal is a bounded walk over one type's adjacency, not a computation that assumes acyclicity | `core/rdf/cycle-detection.ts:182-226` |
| `core/lint/graph-cycles.ts:110-134` (`cycleFinding`), `detectGraphCycles` `:149-162` | Turns each found cycle into a finding | No — produces a finding | `core/lint/graph-cycles.ts:110-162` |
| `core/lint/cycle-axis.ts:122-136` | Counts the findings of this rule and measures them against the population of the declared types' live edges | No — a report record | `core/lint/cycle-axis.ts:122-136` |
| `core/lint/type-consistency.ts:265` | `return ontology.acyclicRelationshipTypes.length === 0 ? [acyclicityFinding()] : [];` — reports the ABSENCE of a declaration | No — reads the list's length, never the stored edges | `core/lint/type-consistency.ts:265` |
| `stack_ontology.ts:134` | Passes the declaration through to the storage read | No — no computation | `stack_ontology.ts:134` |

The two traversals a naive reading blames are NOT consumers of the axiom:
`ancestorsOf` (`core/ontology.ts:556`, loop `:558-563`, visited-dedupe at `:561`, called `:587`)
walks `parentsOf`, built from entity-type `subtypes` (`:436-449`, `:508`), and
`validateOntology` already throws on a subtype cycle (`assertNoCycle` `:441-462`, throws `:457`).
`walkStatement` (`core/graph_read.ts:520`, recursive CTE `:528-573`) never reads
`acyclicRelationshipTypes`; it is bounded by `and not r.to_entity_id = any(w.visited)` (`:556`) and
`and w.depth < ${maxDepth}` (`:557`), with the schema cap
`max_depth: pydanticInt({ ge: 1, le: 5 }).default(2)` (`routes/aks/query-params.ts:134`) and per-path
semantics documented at `routes/aks/traverse.ts:28-33`.

So, by S2, a cycle of a declared acyclic type is TOLERABLE: nothing depends on the assumption beyond
being reported. The verdict path is the only consequence that reaches a user —
`packages/foundation/src/lint-verdict.ts:117` filters `threatOf(finding) === "HIGH"` and returns
`{ decision: "review", causes: [...] }` at `:119`, and
`packages/wiki/src/dimensions/coordinator.ts:157` holds
`const BLOCKING_DIMENSIONS: readonly DimensionName[] = ["kg"];`, so a KG `review` becomes HTTP 409.
The Lead's decision: **demote `kg.relationship-cycle` from `HIGH` to `MEDIUM`**, which is S3.

**L3** — T2 and T3 landed; the unit is BLOCKED on an edit-surface conflict, recorded here so it can
be resumed without re-deriving it.

Observed RED before the fix (three failing tests, two pinning files):
`detectGraphCycles — a tolerant criterion reports and does not refuse (S3, S4) > classifies a cycle
it found over stored rows as MEDIUM` → `AssertionError: expected 'HIGH' to be 'MEDIUM'`;
`... > does not turn a cycle-only finding set into a review verdict` → `expected { decision:
'review', …(1) } to deeply equal { decision: 'proceed', causes: [] }`;
`a cycle no longer refuses an ingest (S4) > commits a run whose only blocking-dimension finding is a
cycle` → `IngestBlockedByThreat: ingest blocked: a high threat requires human review`.

Observed GREEN after the literal became `MEDIUM` (`graph-cycles.ts:129`, line count unchanged so
every `graph-cycles.ts:129` anchor in `docs/` and `flow-surface.ts` still points at the literal):
the colocated suites of the touched files pass — `graph-cycles.test.ts` 3, `cycle-axis.test.ts` 12,
`ingest-verdict-cycle.test.ts` 3 (before: 1 and 12, and the new file did not exist).

Differential against the base commit (`git archive fd0f7ae5` into a `mktemp -d`, the same probe file
byte-identical in both trees, driven through `stampFindingIds` → `lintVerdict` →
`refuseUnlessClear`, which is what the host maps to `409`):

```
base:   PROBE cycle-only threats=HIGH   decision=review  gate=IngestBlockedByVerdict status=409
        PROBE other-unchanged-high threats=HIGH decision=review gate=IngestBlockedByVerdict status=409
change: PROBE cycle-only threats=MEDIUM decision=proceed gate=none                  status=200
        PROBE other-unchanged-high threats=HIGH decision=review gate=IngestBlockedByVerdict status=409
```

Only the cycle line moved; the other HIGH finding is byte-identical; both runs exit 0 with empty
stderr.

**The blocker.** Fifteen pre-existing assertions across eight files pin the old `HIGH` and the `409`
it produced, and none of the eight is in this unit's allowed edit surfaces:

| File | Failing tests |
| --- | --- |
| `packages/llmwiki-kg/ts/src/core/lint/graph-cycles-tier.test.ts` | 3 (`:56`, `:63`, `:75`) |
| `packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.test.ts` | 2 |
| `packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal.test.ts` | 2 |
| `packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-tier.test.ts` | 2 |
| `packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-absence.test.ts` | 1 |
| `packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts` | 1 (`:357`) |
| `packages/api/src/lint-threat-axis.test.ts` | 1 (`:268`, "exactly one production producer of HIGH") |
| `packages/api/src/host/wiki-hold-path-proof.test.ts` | 3 |

The Lead is asked to approve those exact paths before this unit can be green. Everything else
verified clean: `typecheck:kg` 572 files 0 diagnostics, `typecheck:tests` 2070 files 234 baseline
diagnostics no regression, `tsc --noEmit` silent, `lint` exit 0 with `554/393/420`,
`fallow audit --changed-since fd0f7ae5` "No issues in 4 changed files".

**L4** — The blocker is cleared: the Lead approved the eight paths L3 named for correction, plus the
four documentation files that carry the rationale, and each path is corrected by the segment that
owns it. The ruling below was applied uniformly to every one of them, and this segment applied it to
the kg zone named in its own surface.

**The ruling.** An assertion that pinned the SHIPPED cycle rule at `HIGH` — its tier, the `review`
verdict it produced, the `409` or the refusal it raised — pins `MEDIUM`, `proceed` and an admitted
compile today, and is rewritten to that new truth. An assertion whose PURPOSE is to exercise the
refusal MECHANISM generically no longer borrows the shipped rule for its blocking tier: it constructs
an explicit `threat: "HIGH"` over the same finding instead, so the mechanism is still proven while
the tier it is proven with is stated as the fixture it is. No assertion was deleted and none was
weakened into a tautology. The precedent is `core/lint/graph-cycles-tier.test.ts` (shipped finding
asserted `MEDIUM` + `proceed`, a lifted copy in `blockingFinding()` proving refusal still works) and
`core/lint/graph-cycles.test.ts` (severity, class, engine and assumption preserved; `MEDIUM` +
`proceed` pinned) — both already in the tree and not modified by this segment.

**Why the ruling applies uniformly.** `Threat` admits `MEDIUM`
(`packages/foundation/src/lint-threat.ts:71`), only `threatOf(finding) === "HIGH"` produces
`{ decision: "review" }` (`packages/foundation/src/lint-verdict.ts:117-119`), and a KG `review`
becomes `409` because `BLOCKING_DIMENSIONS` holds `"kg"`
(`packages/wiki/src/dimensions/coordinator.ts:157`). Demoting the cycle therefore stops it refusing an
ingest, and nothing else about the finding moves.

**What this segment corrected, with the observed red and green.** Before: `verdict-gate.test.ts`
2 failed / 1 passed, `compile-verdict-refusal.test.ts` 2 failed, `compile-verdict-refusal-tier.test.ts`
2 failed, `compile-verdict-refusal-absence.test.ts` 1 failed, `mcp/lint-kg.test.ts` 1 failed /
10 passed. After: 5 passed, 2 passed, 2 passed, 1 passed and 11 passed respectively
(`./node_modules/.bin/vitest run <file> --maxWorkers=2`, one file at a time). Per file:

| File | Old pin | New pin |
| --- | --- | --- |
| `routes/ingest/verdict-gate.test.ts` | the refusal was raised by the shipped `cycleFinding` | `blockingFinding()` lifts the tier, asserts `threat` is the ONLY moved field, and a new case admits the shipped value without throwing |
| `routes/ingest/compile-verdict-refusal.test.ts` | "NO injected reader", `recomputed.threat` `HIGH` | an injected `cycleLifted` serves the real finding with one field moved; the refusal still names `HIGH threat`, while the recomputed finding is `MEDIUM` and restoring that one field makes the served finding equal it |
| `routes/ingest/compile-verdict-refusal-tier.test.ts` | production read `HIGH` → `409`; downgraded reader → `200` | inverted: the production read at the rule's own `MEDIUM` admits and its rows land, and `cycleLifted` refuses the same rows at `409` with the fingerprint unchanged |
| `routes/ingest/compile-verdict-refusal-absence.test.ts` | "the blocking findings are exactly the cycle" | the declaration produces the cycle finding at `MEDIUM`; emptying it removes the finding, reports the absence as the `LOW` `kg.ontology-acyclicity-undeclared` record, and the compile is still admitted |
| `mcp/lint-kg.test.ts` | the tool serves `HIGH` and `review` over real rows | the tool serves `MEDIUM` and `proceed` over the same rows, with the declared field asserted PRESENT (a rule that declares none serves no `threat` key) |

The hits in those files that were deliberately left alone are the ones that never named the cycle
rule: the synthetic `orphan("…", "HIGH")` fixtures in `mcp/lint-kg.test.ts` (`:250`, `:513`,
`:525`) and the `MEDIUM` cause literal and `not.toContain("HIGH")` preserve case in
`verdict-gate.test.ts` (`:213`) exist to exercise the refusal and rendering mechanisms generically,
so they keep their explicit `HIGH` and their `MEDIUM`.

**The `packages/api/src/lint-threat-axis.test.ts:268` ruling.** That case asserted the stripping
enumerated exactly one production producer of `HIGH`. It is rewritten to pin the TRUE enumeration of
shipped `HIGH` producers, which is now empty, keeping the enumeration structure intact — the case
still reads the axis and compares the whole set rather than asserting "no HIGH anywhere" — and it
carries a comment recording that the sibling contradiction unit is expected to make the enumeration
non-empty again.

**The consequence this unit leaves in the tree.** The demotion leaves NO shipped lint rule declaring
`HIGH` until the contradiction unit lands: `graph-cycles.ts:129` was the last one. Two surfaces still
say otherwise and are outside this unit's edit surface, so they are recorded here rather than fixed
silently: `mcp/tools.ts:132` advertises `"One rule produces HIGH: kg.relationship-cycle"` and
`:117` explains it in the module's own doc comment, and `mcp/lint-kg.test.ts:282` asserts that
sentence. The assertion still passes — it pins production text, not the rule's tier — so nothing is
red, but the sentence it pins is false as of S3 and should be corrected by whoever owns that file.

**L5** — The owner's ruling applied, the whole gate set green, and the unit is ONE commit.

**The owner's consequence, quoted verbatim, as the headline of this entry:**

> "After this commit **no production rule produces HIGH**. An ingest that used to be refused on a cycle now succeeds with 200 and a MEDIUM finding, because the evidence says a cycle breaks no consumer. That is the point of the change and it must be stated as a *reduction in blocking*, not as a tier tidy-up: BLOCKING_DIMENSIONS=["kg"] has nothing to block on until the contradiction engine lands and becomes the sole HIGH producer. Anyone reading the doc must see that this commit loosens a gate, with the differential (cycle-only 409 -> 200, unchanged HIGH still 409) as the proof."

**The differential, re-run on the change side only.** `git diff fd0f7ae5 --
packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` is still exactly the tier literal plus the
comment beside it (`threat: "HIGH"` -> `threat: "MEDIUM"` and its two-line rationale), so the base
half recorded in L3 cannot have moved. The change side was therefore re-driven alone, by a transient
untracked `test/diff-cycle-verdict.test.ts` that reads the SHIPPED tier off `cycleFinding` and walks
`stampFindingIds` -> `lintVerdict` -> `refuseUnlessClear`, printing:

```
PROBE cycle-only threats=MEDIUM decision=proceed gate=none status=200
PROBE other-unchanged-high threats=HIGH decision=review gate=IngestBlockedByVerdict status=409
```

Against L3's base half (`cycle-only threats=HIGH decision=review gate=IngestBlockedByVerdict
status=409`, `other-unchanged-high` unchanged at 409), only the cycle line moved. The probe was then
deleted and `git status --porcelain` no longer names it.

**The three diagnoses that decided the edits.**

1. *The citation regression.* `packages/api/src/parity/flow-surface-evidence-citation.test.ts:114`
   (`for (const drive of DRIVES) expect(span).toContain(drive);`) failed with
   `AssertionError: expected 'import { createDimensionsPort } from …' to contain 'refuses with the
   block\'s own code an…'`: the registers cited `:79-155`, which after the fourth drive was added is
   the file's import block. At the time of the diagnosis the three drives were `it(` at `:185`,
   `:209` and `:234` and their third body ended at `:263`, so `:184-263` was the span that contained
   all three descriptions and exactly three `it(` lines — the second assertion in that case
   (`expect(span.match(/^\s+it\(/gm)?.length).toBe(DRIVES.length)`) is what makes any wider range
   wrong rather than merely larger. The shared `expectRowsLanded` helper the owner then approved
   (see L6) shifted every drive down by 14 lines and shortened two bodies, so the same rule re-derives
   the span as `:201-277`, which is what both registers and this document now carry.
2. *The registers are parity-locked BY VALUE.* `flow-surface-parity.test.ts` holds
   `const texts = new Set(evidence.map((entry) => entry.text)); expect(texts.size).toBe(1);` over the
   six `pending_resolution_*` declarations, and `flow-surface-evidence-citation.test.ts` repeats the
   same assertion, so the wiki copy may not be edited alone. Both copies were therefore edited to the
   same new sentence, proved identical by diffing the two extracted `THE_HIGH_BLOCK_AND_ITS_HOLD`
   blocks (byte-identical, 22 lines) and by diffing the ASSEMBLED strings (identical).
3. *`mcp/tools.ts:117,132`.* `:132` is inside the `LINT_KG_DESCRIPTION` string literal, which is
   served as `description: LINT_KG_DESCRIPTION` on the `{ name: "lint_kg", … }` tool object
   (`:458-460`) — a tool-schema description, so the text was corrected and no field, type or shape
   moved. `:117` is the module doc comment that explains that description and was corrected with it.

**What this unit changed, file by file.**

| File | Change |
| --- | --- |
| `packages/wiki/src/mcp/flow-surface.ts:298-318`, `:312`, `:415` | `THE_HIGH_BLOCK_AND_ITS_HOLD`: the "exactly one production rule declares HIGH" claim replaced with the tier census this commit ships (no production producer; `kg.relationship-cycle` reports at `MEDIUM`; the contradiction engine is the rule being wired to become the sole producer), and the citation `:79-155` -> `:201-277` in both the sentence and the `pending_resolution_list` comment |
| `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts:283-303`, `:297`, `:423` | the same sentence, byte-identical, and the same citation correction in both places |
| `packages/api/src/parity/flow-surface-evidence-citation.test.ts:98` | the served-sentence phrase pin re-derived from the new sentence |
| `packages/api/src/parity/flow-surface-parity.test.ts:494-537` | the self-comparing `HIGH_DENIAL` pin replaced by two falsifiable ones: the new sentence pinned phrase by phrase, and a CENSUS that scans the two rule trees for `threat: "HIGH"` and asserts the matching FILE LIST is empty, with the `graph-cycles.ts` `MEDIUM` file as the non-vacuity control (the same population and predicate `packages/api/src/lint-threat-axis.test.ts:279-312` scans) |
| `packages/llmwiki-kg/ts/src/mcp/tools.ts:110-121`, `:130-134` | `lint_kg`'s served description no longer claims a `HIGH` producer: it states the census and names the contradiction engine as the rule being wired. TEXT ONLY |
| `packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts:275-282` | the pin that carries that served sentence re-derived, so it pins the new text rather than the old |
| `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:104-109` | the "a production KG rule DOES declare a `HIGH` threat today" paragraph corrected to `UNREACHABLE TODAY`, naming `graph-cycles.ts`'s `MEDIUM` and the contradiction engine as the arriving producer; no logic, no structure touched |

Nothing else under `packages/wiki/` moved: `git status --porcelain` names exactly
`packages/wiki/src/mcp/flow-surface.ts` (both citation sites and the one sentence) and the untracked
`packages/wiki/src/dimensions/ingest-verdict-cycle.test.ts` another worker added for S4.

**The gate set, every exit code and count.** One `./node_modules/.bin/vitest run … --maxWorkers=2`
invocation over `packages/api/src/parity/` plus every suite this feature touches: exit 0, **Test
Files 31 passed (31), Tests 169 passed (169)**. Named suites inside it: `flow-surface-evidence-citation.test.ts`
2, `flow-surface-parity.test.ts` 14, `flow-surface-http-direction.test.ts` 3, `graph-cycles.test.ts` 3,
`graph-cycles-tier.test.ts` 3, `cycle-axis.test.ts` 12, `ingest-verdict-cycle.test.ts` 3,
`verdict-gate.test.ts` 5, `compile-verdict-refusal.test.ts` 2, `compile-verdict-refusal-tier.test.ts` 2,
`compile-verdict-refusal-absence.test.ts` 1, `compile-ontology-degrade.test.ts` 5, `mcp/lint-kg.test.ts` 11,
`api/src/lint-threat-axis.test.ts` 12, `api/src/host/wiki-hold-path-proof.test.ts` 4,
`test/lint-threat-blocking.test.ts` 9, `test/lint-docs-contract.test.ts` 3,
`test/config-prose-rot-guard.test.ts` 9, `test/mcp/union-inventory-matches-registries.test.ts` 1,
`test/mcp/no-graph-inventory.test.ts` 1, `test/mcp/default-entry-graph-tools.test.ts` 1,
`core/health/served-prose-citations.test.ts` 15, and the eight `parity/openapi-ingest/*` suites.
Then, one run each: `corepack pnpm run typecheck:kg` exit 0 (572 files, 0 diagnostics, no
regression); `corepack pnpm run typecheck:tests` exit 0 (2070 files, 234 baseline diagnostics in 85
files, no regression); `corepack pnpm exec tsc --noEmit` exit 0 (silent); `corepack pnpm run lint`
exit 0 with `554 baseline violations in 393 files across 420 rule/file entries; no regression`;
`corepack pnpm exec fallow audit --changed-since fd0f7ae5` exit 0, non-vacuous (22 changed files),
dead code 0, complexity 0, duplication 1.

**The one fallow finding, quoted and NOT fixed here.** The single clone group is inside a file this
unit does not own:

```
      7 lines  2 instances
    packages/api/src/host/wiki-hold-path-proof.test.ts:220-226
    packages/api/src/host/wiki-hold-path-proof.test.ts:276-282
```

Those are the two `stackFingerprint` / landed-rows assertions of the justify drive and of the new
admission drive; extracting them into one helper in that suite would remove it. The
`cycleLifted` duplication flagged between `compile-verdict-refusal.test.ts` and
`compile-verdict-refusal-fixtures.ts` was NOT reported by fallow, and per the owner's ruling it is
left alone as a named follow-up (`compile-verdict-refusal-fixtures.ts` is outside this unit).

**Corrected by this unit, and NOT left false.** The two surfaces L4 recorded as still saying a rule
produces `HIGH` (`mcp/tools.ts:117,132` and both `flow-surface.ts` registers) are corrected here
rather than carried as follow-ups, because a commit must state the truth at that commit.

**False as of S3 and still standing, named follow-ups only** (comments in test files, no assertion
pins them, none is in this unit's surface):
`test/lint-threat-blocking.test.ts:19` ("A production rule DOES declare a `HIGH` threat today"),
`packages/wiki/src/mcp/resolutions.test.ts:24` and `packages/api/src/host/api-resolutions.test.ts:15`
("A production rule DOES declare `HIGH` …"). Each says the demoted rule still declares the blocking
tier; each should read the census stated above.

Commit: 3df291b89e25cb406152b0c2d85cd090ab968dda — the unit's single commit on this branch. The SHA
this line originally carried (`c26cf79a…`) was a pre-amend object the fold replaced, so it named nothing
reachable here; the amend that recorded it is L7's subject.

**L7** — TRUTH-FIXUP after an independent acceptance review, carried by the commit whose parent is
`3df291b89e25cb406152b0c2d85cd090ab968dda`. Four statements were false as of L5 and are corrected here,
so every sentence in the tree is true at the new commit. Nothing behavioural moved: comments, document
prose and one document field only — no logic, no assertion, no schema, no type signature, no line count.

1. `docs/ingest-api-contract.md:1414-1417` said `lint-stack.ts:103-108` "still names
   `kg.relationship-cycle` as a declaring rule, and that sentence is stale". False about the file it
   cited: the same commit had rewritten `lint-stack.ts:101-114` to `UNREACHABLE TODAY` with the rule
   reporting its cycle at `MEDIUM`. It now re-points to `:104-111` and states what that comment says.
2. `docs/high-threat-resolutions.md:380-383` made the same claim ("it still names … declares `HIGH`").
   It now records that no clause of that comment is stale, naming `UNREACHABLE TODAY` and `MEDIUM`.
3. `packages/foundation/src/lint-threat.ts:28-30` — a SHIPPED module doc comment said
   `kg.relationship-cycle` "declares `HIGH` today via `lintKgStack`". It now states the census: the
   rule reports `MEDIUM`, since nothing assumes acyclicity, and the contradiction engine is the rule
   being wired as the sole `HIGH` producer. Prose only, and LINE-COUNT NEUTRAL on purpose: `:63` and
   `:94-98` are cited by both `flow-surface.ts` registers, which this unit may not edit.
4. This document recorded `Commit: c26cf79a…`, a pre-amend object that does not exist on this branch.
   Every occurrence now names `3df291b8…`, the branch's real commit.

Stale test-file HEADERS from the same census, corrected in the same commit because a comment stating a
false tier is the same defect: `packages/api/src/host/api-resolutions.test.ts:15-17`,
`packages/api/src/host/kg-block-preview-reachability.test.ts:27-29`,
`packages/api/src/lint-verdict.test.ts:40-44`,
`packages/llmwiki-kg/ts/src/routes/ingest/compile-lint-after-graph.test.ts:144-146` and `:378-379`. Every
one of those line sites was read first and confirmed to be a comment; no assertion was touched.

STILL FALSE, named as follow-ups because they sit outside this unit's edit surface: the same sentence
as (3) survives at `packages/wiki/src/mcp/resolutions.test.ts:24`,
`packages/wiki/src/services/ingest/resolution-hold.test.ts:28`,
`packages/wiki/src/dimensions/kg/commit-findings.test.ts:17` and `:112` (a comment above an assertion,
not the assertion), `packages/wiki/src/dimensions/cross-dimension-lint-order.test.ts:10`,
`packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts:17` and `test/lint-threat-blocking.test.ts:19`.
The first `packages/wiki/**` site is the one the owner's lift deliberately left out.

KNOWN MESSAGE INACCURACY, not rewritten because history is not rewritten here: the previous commit's
message cites `:184-263` for the fourth flow-surface drive; L6's shared helper moved the span, and both
registers plus this document carry `:201-277`.

NAMED FOLLOW-UP, not a falsehood and not repaired here: L5 replaced the `HIGH_DENIAL` pin in
`packages/api/src/parity/flow-surface-parity.test.ts` and, with it, the inverse guard — a future sentence
claiming a `HIGH` producer that does not exist would now fail nothing. The census pin that replaced it
scans the two rule trees for `threat: "HIGH"` and catches a shipped rule, not prose.

Commit: the truth-fixup commit whose parent is `3df291b89e25cb406152b0c2d85cd090ab968dda`.

**L6** — The pre-commit gate blocked the commit on a fallow duplication finding, the owner approved one
surgical fix, and the citation was re-derived from the shifted file.

`bash scripts/fallow-ci.sh` (run by the pre-commit hook; `--no-verify` is not used) failed with
`Fallow CI: 0 dead-code, 0 complexity, 1 duplication introduced since main` and named:

```
      7 lines  2 instances
    packages/api/src/host/wiki-hold-path-proof.test.ts:220-226
    packages/api/src/host/wiki-hold-path-proof.test.ts:276-282
```

Both instances were the same three `stackFingerprint(...)` landed-row comparisons — the justify drive
and the new admission drive. With the owner's approval, and only for that purpose, that file gained
one helper and two call sites:

- `packages/api/src/host/wiki-hold-path-proof.test.ts:184-199` — `expectRowsLanded(world)`, asserting
  exactly the three landed-row expectations the duplicated blocks made
  (`documents`, `entities`, `relationships`, each `toBeGreaterThan(world.before.…)`); no assertion was
  deleted, weakened, or derived from the code under test.
- `:240` (justify drive, `S1`) and `:293` (admission drive, `S3, S4`) — the two call sites. Both drives
  keep their own `it` descriptions, their own `world`, and their own non-row assertions.
- Resulting file: **295 lines**. Drives moved to `it(` at `:202`, `:226` and `:248`, third body ends at
  `:277`, fourth drive at `:280` — so the re-derived citation is **`:201-277`**, and both registers plus
  this document carry it (the parity-locked sentence stays byte-identical, 22 lines).

Re-run after the fix: the file plus `packages/api/src/parity/` green (see L5's invocation extended
below), `fallow audit --changed-since fd0f7ae5` exit 0 with the clone group GONE (dead code 0,
complexity 0, duplication 0, still non-vacuous over 22+ changed files), and `pnpm run lint` exit 0 with
`554 baseline violations in 393 files across 420 rule/file entries; no regression`.
