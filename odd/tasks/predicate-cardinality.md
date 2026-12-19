# predicate-cardinality

Branch: `fix/predicate-cardinality` off `main` @ `9c4407d8`. Scope: close the **predicate-cardinality declaration** unit; no push, no primary checkout / `main`, never `test-wiki-agent`, `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`, and never any prod database.

## Specs

S1. Verbatim, assignment scope: "Open and close the **predicate-cardinality declaration** unit on `main` @ `9c4407d8`. New branch in your own worktree off `9c4407d8`. **No push. Do not touch the primary checkout / `main`.** Never touch `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc` (`7981078a`), `AgentDocumentor`, `evidence/`. **Do not touch any prod database.**"

S2. Verbatim, §1 Expose the declaration coherently: "Give `multiValuedPredicates` a configuration channel (env, e.g. `LLMWIKI_MULTI_VALUED_PREDICATES`, parsed the same way as the exclusive list — `engine-config.ts` `readStringList:135-143`) **and its `exclusivePredicates` counterpart coherently**, feeding `predicateCardinalityOf` (`core/semantic/questions.ts:243-253`) and whatever else reads cardinality. **A predicate declared `multi_valued` must NOT generate partial candidates between its distinct objects** (the 5 prod predicates → 0 candidates, deterministic, 0 vendor calls). A predicate declared `single_valued` may."

S3. Verbatim, §2 The DEFAULT decision: "With cardinality `unknown`, **keep today's behaviour (it can yield `partial_conflict`)** — because if `unknown` stopped generating `partial_conflict`, **U1's C2 detection dies** (`IS_A` with `unknown` is what made C2 reportable).

**Answer explicitly, in the spec and the report:** how does the list get populated in a real environment? (env of the deployment, a declaration in the catalog/ontology, a sensible default?) — evaluate the options and recommend one; do not silently pick.

**Also evaluate whether a sane per-predicate pair cap is warranted** so `C(n,2)` cannot explode in prod (today `MAX_PAIRS=1` caps `decide` but not the selection/fan-out). If you add one, state the quantity, unit, window and budget (the repo's meta-rule) and default; if you decide against, say why with the numbers."

S4. Verbatim, §3 Deterministic tests — both sides, RED before GREEN: "(a) the 5 prod multi-valued predicates: `ACTS_IN` with 8 objects → 0 candidates (28 before), `CONSTRAINS` with 4 → 0 (6 before), `PART_OF`/`GRANTS`/`INTEGRATES_WITH` → 0; (b) **C2 (`IS_A`, two distinct objects, `unknown`) still yields a reportable `partial_conflict`** (band moderate, `keepsFinding` per the 0.7 threshold); (c) **C1/C3 (`opposed_polarity`, same pair) still HIGH**. **No vendor calls — this is deterministic. If you want a billed probe, ask me for a number first.**"

S5. Verbatim, §4 What happens to the 37 findings already written in prod: "**Say exactly what the code does after this fix:** does a re-evaluation/recompile replace the verdict, or do the `kg_contradiction_findings` / `kg_contradiction_verdicts` / blocks rows stay? Trace it (`contradiction-store.ts`, the verdict store, the recompile path, `contradiction-verdict-store` upsert/replace semantics) with `path:line`. **Then give the owner the most honest recommendation** — do they stay as non-blocking MEDIUM? Are they closed by an act (which)? Is the stack re-compiled/re-assessed and the verdicts replaced? **Do not touch any prod DB — read the code and answer.**"

S6. Verbatim, §5 Gates, docs, spec, report: "TDD; repo limits (400-line files, 40-line functions/tests). Record the unit in a feature doc under `odd/tasks/` (the ODD format: header, `## Specs` with `S#`, `## Tasks`, `## Log` with this assignment verbatim as L1). **Update every doc, enumeration and pin the new env/contract touches** (e.g. `docs/` records that list the contradiction env vars, `engine-config`, `docs/kg-mcp.md` if the contract is described). Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: same 10 violations in 7 untouched files), `FALLOW_BASE=9c4407d8 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.** Commit with Conventional messages."

S7. Verbatim, Report: "**Report:** branch + SHAs; the env/declaration contract (names, defaults, parsing) and **how the owner declares it in prod**; the `unknown` default decision and the pair-cap decision (with numbers); the RED→GREEN numbers for (a)(b)(c); the answer to §4 with `path:line` and the recommendation; whether the fix is backward-compatible with the pair's certified records (it must not touch the pair's tree); gate results; FAILED/SKIPPED/UNPROVEN. `Risk: item N (reason)`."

## Decisions (answers to S3, owner-visible)

D1 — Configuration channel (S2): canonical env var `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES`, sibling of `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES`, parsed by the same `readStringList` (trim, drop blanks, dedupe, freeze), default `[]`. `ContradictionEngineConfig` gains `readonly multiValuedPredicates: readonly string[]`; both lists flow from the parsed config into `runContradictionEngine` → candidate suppression and `assessSemanticConflict`/`buildSemanticConflictRequest`/`predicateCardinalityOf`, with the existing precedence `exclusivePredicates` > `multiValuedPredicates`. The assignment's `e.g. LLMWIKI_MULTI_VALUED_PREDICATES` is illustrative; the prefixed name keeps the env family coherent. T2 records the exact flow with `path:line`.

D2 — `unknown` default kept (S3): cardinality `unknown` keeps today's behaviour (open pair that can yield `partial_conflict`) because U1's C2 detection (`IS_A` with `unknown`) depends on it. Population options: (i) deployment env `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` — recommended: no schema, matches the existing exclusive list, the owner sets it in the prod deployment env; (ii) a catalog/ontology declaration per stack — more precise but needs schema/surface work outside this unit; (iii) built-in defaults in code — rejected: predicate cardinality is a domain judgement and a code literal would silently suppress C2-style findings. Recommendation: (i).

D3 — Pair cap (S3): no new per-predicate pair cap. Declaring a predicate `multi_valued` removes its distinct-object pairs from billing (37 → 0 requests); the per-pass total ceiling `LLMWIKI_CONTRADICTION_MAX_PAIRS` (default 200) bounds candidate selection and requests; a silent per-predicate truncation would drop genuine C2-style `partial_conflict` findings for `unknown` predicates. Numbers: 8 objects → 28 pairs, 4 → 6, 1 → 1; reaching the default 200 total in one group needs n ≥ 21 objects (21·20/2 = 210). T2 records the exact fan-out semantics with `path:line`.

D4 — Accounting (S2/S4): the multi-valued skip stays in `evaluateAdmitted` (after the ceiling) via the project's one shared `isDeclaredMultiValued`; "0 candidates" is observed as 0 assessments and 0 vendor requests with `suppressedCandidates` 28 (28 before), preserving `totalCandidates = keptCandidates + droppedCandidates` and `kept = assessments + droppedFindings + suppressedCandidates`; `candidates.ts` keeps consulting no cardinality declaration.

## Tasks

| T# | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S7 | gentle-ai-worker | done | pending close-out |
| T2 | S2, S3, S4, S6 | gentle-ai-worker | pending | pending close-out |
| T3 | S5 | gentle-ai-worker | pending | pending close-out |
| T4 | S5-S7 | gentle-ai-verify + gentle-ai-worker | pending | pending close-out |

## Log

L1. Verbatim Manager assignment:

```text
Project assignment for branch fix/predicate-cardinality:

Open and close the **predicate-cardinality declaration** unit on `main` @ `9c4407d8`. New branch in your own worktree off `9c4407d8`. **No push. Do not touch the primary checkout / `main`.** Never touch `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc` (`7981078a`), `AgentDocumentor`, `evidence/`. **Do not touch any prod database.**

## The problem measured in prod

After U1 (divergence detection), the owner's production run produced **37 MEDIUM `partial_conflict` findings, all false positives from `C(n,2)`**: `ACTS_IN` on "Gerente" with 8 objects → 28 pairs; `CONSTRAINS` on "Ver" with 4 → 6; `PART_OF` 1; `GRANTS` 1; `INTEGRATES_WITH` 1 = 37 exactly. All five predicates are genuinely multi-valued. They arise because **cardinality is `unknown`**: `multiValuedPredicates` is `?? []` (`evaluate.ts:412-414`, `:464`) with **no env and no mapping**, and `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` is empty by default (`engine-config.ts:158`).

## 1. Expose the declaration coherently

Give `multiValuedPredicates` a configuration channel (env, e.g. `LLMWIKI_MULTI_VALUED_PREDICATES`, parsed the same way as the exclusive list — `engine-config.ts` `readStringList:135-143`) **and its `exclusivePredicates` counterpart coherently**, feeding `predicateCardinalityOf` (`core/semantic/questions.ts:243-253`) and whatever else reads cardinality. **A predicate declared `multi_valued` must NOT generate partial candidates between its distinct objects** (the 5 prod predicates → 0 candidates, deterministic, 0 vendor calls). A predicate declared `single_valued` may.

## 2. The DEFAULT decision — document it and reason it in the spec

With cardinality `unknown`, **keep today's behaviour (it can yield `partial_conflict`)** — because if `unknown` stopped generating `partial_conflict`, **U1's C2 detection dies** (`IS_A` with `unknown` is what made C2 reportable).

**Answer explicitly, in the spec and the report:** how does the list get populated in a real environment? (env of the deployment, a declaration in the catalog/ontology, a sensible default?) — evaluate the options and recommend one; do not silently pick.

**Also evaluate whether a sane per-predicate pair cap is warranted** so `C(n,2)` cannot explode in prod (today `MAX_PAIRS=1` caps `decide` but not the selection/fan-out). If you add one, state the quantity, unit, window and budget (the repo's meta-rule) and default; if you decide against, say why with the numbers.

## 3. Deterministic tests — both sides, RED before GREEN

(a) the 5 prod multi-valued predicates: `ACTS_IN` with 8 objects → 0 candidates (28 before), `CONSTRAINS` with 4 → 0 (6 before), `PART_OF`/`GRANTS`/`INTEGRATES_WITH` → 0; (b) **C2 (`IS_A`, two distinct objects, `unknown`) still yields a reportable `partial_conflict`** (band moderate, `keepsFinding` per the 0.7 threshold); (c) **C1/C3 (`opposed_polarity`, same pair) still HIGH**. **No vendor calls — this is deterministic. If you want a billed probe, ask me for a number first.**

## 4. What happens to the 37 findings already written in prod

**Say exactly what the code does after this fix:** does a re-evaluation/recompile replace the verdict, or do the `kg_contradiction_findings` / `kg_contradiction_verdicts` / blocks rows stay? Trace it (`contradiction-store.ts`, the verdict store, the recompile path, `contradiction-verdict-store` upsert/replace semantics) with `path:line`. **Then give the owner the most honest recommendation** — do they stay as non-blocking MEDIUM? Are they closed by an act (which)? Is the stack re-compiled/re-assessed and the verdicts replaced? **Do not touch any prod DB — read the code and answer.**

## 5. Gates, docs, spec, report

TDD; repo limits (400-line files, 40-line functions/tests). Record the unit in a feature doc under `odd/tasks/` (the ODD format: header, `## Specs` with `S#`, `## Tasks`, `## Log` with this assignment verbatim as L1). **Update every doc, enumeration and pin the new env/contract touches** (e.g. `docs/` records that list the contradiction env vars, `engine-config`, `docs/kg-mcp.md` if the contract is described). Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: same 10 violations in 7 untouched files), `FALLOW_BASE=9c4407d8 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.** Commit with Conventional messages.

**Report:** branch + SHAs; the env/declaration contract (names, defaults, parsing) and **how the owner declares it in prod**; the `unknown` default decision and the pair-cap decision (with numbers); the RED→GREEN numbers for (a)(b)(c); the answer to §4 with `path:line` and the recommendation; whether the fix is backward-compatible with the pair's certified records (it must not touch the pair's tree); gate results; FAILED/SKIPPED/UNPROVEN. `Risk: item N (reason)`.
```

L2. T1 closed by gentle-ai-worker: the feature contract `odd/tasks/predicate-cardinality.md` was created verbatim from the parent-supplied text (header, `## Specs` S1-S7, the owner-visible `## Decisions` D1-D4, `## Tasks` T1-T4, `## Log` with L1 verbatim). No source, test, or doc file outside this document was touched. Slice boundary: this contract file only — T2 starts the implementation work unit.
