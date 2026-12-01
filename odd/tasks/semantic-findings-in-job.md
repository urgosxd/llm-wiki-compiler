# Semantic contradiction findings in the ingest job

Semantic contradiction findings become visible in the ingest job; HIGH keeps its ask flow byte-identical. Branch `feat/semantic-findings-in-job`, base `3d7c751d`.

## Specs

**S1.** "en el job se deben ver" — semantic contradiction findings are visible in the job panel, beside the deterministic findings.

**S2.** "se debe evaluar el graph change recién compilado" — the semantic engine assesses on the JOB surface's KG compile stage, evaluating the freshly compiled graph change there (today it runs ONLY on the KG compile route, `compile-chunks.ts:400`; the job surface never calls it — grep-verified).

**S3.** "el high bloquea la transaccion en la forma en que ya esta" — the HIGH ask flow is byte-identical to today's: judged grave+confident → the system ASKS the user permit/not-permit; PERMIT → compilation proceeds; NOT PERMIT → BOTH compilations (wiki and KG) abort. No line of the existing mechanism changes.

**S3-bis.** "se deben hacer una lista de preguntas para cada high" — the ask carries ONE INDIVIDUAL QUESTION PER HIGH (finding + its own token), and "estos deben ir todos no solo 200 como maximo a diferencia de medium" — the question list is UNCAPPED: every HIGH travels. A capped question list would be a question never asked: the user answers the 200 seen and the 201st blocks forever unasked. Semantics: ALL answered permit → both compilations proceed; ONE answered not-permit → both abort. Resolution is per-finding via the existing `resolve_contradiction` (infra exists; no new mechanism).

**S4.** "tambien se podran resorver via mcp pero es a futuro no se hara ahora" — MCP resolution stays as-is; UI resolution is future. The job SHOWS; it does not resolve.

**S5.** One source of truth: the engine persists to `kg_contradiction_findings` — the same table `list_contradictions` reads today and the future resolution UI will read. No second store.

**S6.** `findingCount` does not change meaning (Manager condition): contradictions travel in their OWN separate optional member on `byDimension.kg`; the invariant `Σ findingsByThreat + untieredCount === findingCount` stays intact and NEVER counts contradictions (they are a disjoint set, pinned by `contradiction-wiki-path.test.ts:79-83`).

**S7.** `MEDIUM_IS_MCP_ONLY` (`mcp/flow-surface.ts:396-402`) is RE-REGISTERED, not silently deleted: visibility moves to the job; RESOLUTION stays MCP-only. The original reason (`odd/tasks/contradiction-lint-wiring.md` L9 'report-once-and-forget'; `stored-contradictions.ts:11-22` readers that must not pay; `:56-60` arity contract) is quoted in the re-registration, and the new cost statement is explicit: the billed assessment is paid ONCE per ingest (at compile, outside any transaction per `compile-lint.ts:21`), never per read.

**S8.** Durability: `wiki.ingest_job.payload` is never deleted — the new member is OPTIONAL, absence means the record predates the field, and absence is NEVER read as zero.

**S9.** No double-count: deterministic findings and semantic contradictions are disjoint sets; the job's deterministic findings still come from `lintKgStack` (`findings-on-transaction.ts:77-78`), which still composes nothing (the pin survives).

**S10.** Caps: HIGH questions UNCAPPED (S3-bis). MEDIUM (non-blocking) contradictions capped at 200 with `omittedCount` beside — the same mechanism as deterministic findings.

## Tasks

- T1 (all S) — this document. Route: inline. Commit: `430af867`.
- T2 (S2, S9) — the engine's assessment wired into the job's KG compile stage, outside any transaction: `assessCommittedGraphChange` / `committedAssessmentAfterCommit` in `packages/llmwiki-kg/ts/src/core/lint/committed-graph-assessment.ts`, called from `createKgDimension`'s `commit` as an `afterCommit` step; the coordinator collects it in `dimensions/projections.ts`. Route: inline. Commit: `785cfcc6`.
- T3 (S1, S3-bis, S6, S8, S10) — the payload member: `questions` (uncapped, one per HIGH, with finding id, token and the finding) + `reported` (non-grave capped at 200 with `omittedCount`), beside `findingCount` and never inside it. Route: inline. Commit: `6040b1ef`.
- T4 (S7) — `MEDIUM_IS_MCP_ONLY` re-registration plus the `docs/kg-mcp.md` and `docs/ingest-lint-contract.md` rows. Route: inline. Commit: `c04f7120`.
- T5 (gates) — `tsc --noEmit`, `tsc -p packages/llmwiki-kg/ts/tsconfig.json --noEmit`, `typecheck:tests`, `typecheck:kg`, `lint`, both fallow at `FALLOW_BASE=3d7c751d`, focused suites, one `vitest related --run`. Route: inline. Commit: <this record>.

## Evidence

- RED (base `3d7c751d` in a scratch worktree, the new tests copied in, `/tmp/sem-job-base` since removed):
  - `test/services/ingest-job-contradictions.test.ts` — the MEDIUM-leg assertion read
    `{"findingCount":1,"findingsByThreat":{},"untieredCount":1,...}: expected undefined to be defined`:
    the base record carried NO member at all (NO TRAESTA EN EL PAYLOAD); two HIGHs answered
    `expected [] to have a length of 2 but got +0`; 240 HIGHs `Target cannot be null or undefined`.
  - `test/dimensions/kg-dimension.test.ts` — the wiring case failed at base: `afterCommit` was absent.
  - `packages/llmwiki-kg/ts/src/core/lint/committed-graph-assessment.test.ts` — `Cannot find module
    './committed-graph-assessment.js'`: the seam did not exist.
  - The "no member when nothing assessed" case PASSED at base, which is why it is the PRESERVE pin.
- GREEN (this branch): the 16 focused suites, 115 tests, all green; `test/dimensions/kg-dimension.test.ts`
  15/15 and `committed-graph-assessment.test.ts` 4/4 against a real per-run database.
- PRESERVE: `contradiction-wiki-path.test.ts` (the `lintKgStack` arity and no-composition pin) unchanged
  and green; `ingest-job-untiered-findings.test.ts` unchanged and green.
- Gates: `tsc --noEmit` 0; `tsc -p packages/llmwiki-kg/ts/tsconfig.json --noEmit` 0; `typecheck:tests`
  no regression (234 baselined); `typecheck:kg` no regression; `lint` no regression (552 baselined);
  `fallow:ci` at `FALLOW_BASE=3d7c751d` pass (0/0/0 introduced); `fallow:kg` at the same base pass;
  one `vitest related --run` over every changed source file: 574 files, 3389 tests, green.
- LATER FIX the gates caught: `cross-dimension-lint-order.test.ts` pins that no shipped wiki module
  spells a `HIGH` of its own, and the payload member spelled one twice. The tier is now
  `Extract<Threat, "HIGH">` on the type and a copy of the judgement's own value in the reducer
  (`3e908ef9`).

## Log

- L1 (user, verbatim): "en el job se deben ver, tambien se podran resorver via mcp pero es a futuro no se hara ahora, ademas el high bloquea la transacion en la forma en que ya esta, el high de pregunta y si no respondes se cancela ambias compilaciones de wiki y KG", "el engine tambien produce deterministic medium, y tambien produce high errors, son en los highs que se dispara un flujo donde pregunta al user si permite o no permite si no permite se aborta las 2 compilaciones de las dimensiones", "se deben hacer una lista de preguntas para cada high", "cada high es una pregunta individual y estos deben ir todos no solo 200 como maximo a diferencia de medium".

- L2 (cap raise, appended — S10 untouched above, this record is append-only): `MAX_FINDINGS_PER_DIMENSION` was raised from 200 to **1000**, so `reported` is capped at 1000 with `omittedCount` beside it; S3-bis is unchanged and `questions` stays UNCAPPED, one entry per `HIGH`.
