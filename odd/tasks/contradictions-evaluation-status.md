# Contradictions say whether the engine ran

The `contradictions` member must say WHETHER the semantic engine ran, so an empty list can never again mean both "judged and clear" and "nobody was told it failed". Branch `feat/contradictions-eval-status`, base `39130f98`.

## Specs

**S1.** "cada job del panel dirá si el algoritmo corrió y qué encontró, o si no pudo y por qué."

**S2.** Two distinct states, never conflated: **`evaluated`** (ran; empty lists = verified clear) **≠ `failed`** (could not run: `reason` required). "sin contradicciones (verificado)" ≠ "no se pudo evaluar" — two different sentences on screen.

**S3.** Shape: add `status: "evaluated" | "failed"` (+ `reason?: string`, REQUIRED on `failed`, bounded one line, never a stack) to the `contradictions` member. Mirrors the existing `measurement` vocabulary (complete/not-measured + reason).

**S4.** Durability: records written BEFORE this change carry `contradictions` WITHOUT `status` — a missing `status` reads **UNKNOWN**, never as `evaluated`/clear. The guarantee applies only to records written from this commit on.

**S5.** Absence of the whole member keeps its existing meaning (record predates the field OR nothing assessed) — unchanged.

**S6.** The failure reason must name the cause class (credentials / timeout / provider error) without leaking secrets — bounded, one line, same discipline as `measurement.detail`.

## Tasks

- T1 — this document. Route: inline.
- T2 — the implementation: the seam's failure arm becomes a reported state with the cause class as `reason` (`committed-graph-assessment.ts`), the status flows through the port types (`dimensions/types.ts`) and `contradictionsStateOf` (`lint-findings.ts`) into the payload member (`jobs/types.ts`). Route: inline.
- T3 — the RED leg by mutation, then GREEN, then the mutation proof, then the success path's own "verified clear" test. Route: inline.
- T4 — gates: `tsc --noEmit`, `tsc -p packages/llmwiki-kg/ts/tsconfig.json --noEmit`, `typecheck:tests`, `typecheck:kg`, `lint`, both fallow at `FALLOW_BASE=39130f98`, focused suites, one `vitest related --run`. Route: inline.

## Evidence

- RED at base (`39130f98` exported with `git archive` into `/tmp/eval-status-base`, the final test
  files copied in, node_modules hard-linked): 5 failed | 9 passed across the two focused suites.
  - `committed-graph-assessment.test.ts` — the success case `expected undefined to be 'evaluated'`;
    the forced 401 `expected undefined to be defined` — the seam answered NOT MEASURED for a wired
    engine that could not run; the timeout `expected undefined to be 'failed'`.
  - `ingest-job-contradictions.test.ts` — `expected undefined to be 'evaluated'` and
    `expected undefined to be 'failed'`, and a probe of the base record for a wired engine that could
    not run answered
    `"contradictions":{"questions":[],"reported":[],"omittedCount":0}` — byte-identical to a
    verified clear, with no status anywhere.
  - The 9 that passed at base are the PRESERVE pins: no member when nothing assessed, the MEDIUM leg,
    the two question legs, the 200-cap case, and the counts reconciliation.
- GREEN (this worktree, Node 24.21.0): the two focused suites 14/14; the 0-open-transactions pin
  UNCHANGED and green (`expect(result.openDuringRequest).toBe(0)`), and the refusal case adds its own
  `toBe(0)` sample of the billed call.
- Mutation proof: re-swallowing the failure arm
  (`return undefined; // MUTATION`) turned exactly the two failure cases red
  (`expected undefined to be defined`, `expected undefined to be 'failed'`) while the success, the
  two not-measured and the config cases stayed green; the file was then restored and the suites went
  back to 14/14, with zero `MUTATION` markers left.
- Gates: `tsc --noEmit` 0; `tsc -p packages/llmwiki-kg/ts/tsconfig.json --noEmit` 0; `typecheck:tests`
  2218 files, 234 baselined, no regression; `typecheck:kg` 675 files, 0 baselined, no regression;
  `lint` 552 baselined in 418 rule/file entries, no regression; `fallow:ci` and `fallow:kg` at
  `FALLOW_BASE=39130f98` PASS (0/0/0 introduced, 11 changed files compared — measured in a `/tmp`
  clone of this working tree, because the gate needs a commit object and this branch has no commit
  yet); `vitest related --run` over all 11 changed paths: 712 files, 4252 passed, 5 skipped, 0 failed.
- Sibling branch `feat/caps-to-1000` (worktree `ofk/lwc-caps-1000`): three-way `git merge-file` probe
  of every shared file (`lint-findings.ts`, `jobs/types.ts`, `docs/ingest-lint-contract.md`,
  `test/services/ingest-job-contradictions.test.ts`) — 0 conflicts in all four. My side keeps the
  questions list uncapped and never spells the 200 bound in code; one doc sentence inherited verbatim
  from base (`JobContradictionState`: "…: 200, the only size bound…") is the sibling's to renumber at
  merge.

## Log

- L1 (Chief, verbatim): "hoy 'vacío' puede significar 'corrió y no encontró nada' O 'no corrió y nadie se enteró' … Sin cerrar ese residuo, no se puede garantizar nada." Plus the cost line: small — one seam, one optional field, no wire break; the billed call still runs once per ingest, outside any transaction (unchanged).
