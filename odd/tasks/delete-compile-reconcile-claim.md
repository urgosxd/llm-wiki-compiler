# A terminal succeeded that ran nothing

Branch: fix/delete-compile-claims-reconciliation · Base: cd028b34 (feat/delete-source-by-document-id)

## Specs

S1 — the literal evidence from the human's real run, verbatim:

```
compile.status  succeeded
compile.stage   detect_changes
compile.message "Reconciled the wiki after the source was deleted."
compile.progress  null
whole job        423 ms
stalePages      empty
orphanedPages   empty
the concept page derived from that identity still serves
```

S2 — "the same kind of retraction emitted `⚠ Orphaned: alfa-policy.md (source deleted)` and wrote `orphaned = t` on `wiki.pages`."

S3 — "the delete-triggered compile declares reconciliation at its first stage. 423 ms is not a compile. The word describes work that never happened."

S4 — Deliverable A: "Make the delete-triggered compile reach the phase that marks and prunes, so the page derived from a retracted identity is actually marked — which is what the message already promises." Deliverable B (false, for the record): "If that path deliberately stops at detection, then the stage and the message must say so — no `Reconciled` where nothing was reconciled, and no `succeeded` a reader takes as 'the wiki is now consistent'."

S5 — Required evidence, ONE test: after a delete-triggered job on a scratch stack, assert either `A: the page derived from that identity carries its mark, AND the listing surfaces it` or `B: the job's terminal stage and message no longer claim reconciliation`, and it must print the literal `stage`, `status` and `message`.

S6 — Method and scope: "Test-first: observe RED, and report the RED output verbatim." "Scope is the compile path and its tests. Not the panel, not the ledger identity work, not a refactor. Do not touch docs/." "Write your results to RECONCILE-CLAIM.log in your worktree root as you obtain them — the literal stage/status/message each time." "Do not run the full suite — CI is the gate of record; say so." "No push. Commit on the branch."

## Tasks

T0 Install the workspace (`corepack pnpm install --frozen-lockfile`). S6. route: worker. commit: none (exit 0).
T1 Feature document and RECONCILE-CLAIM.log skeleton. S1-S6. route: worker. commit: 7ad1055b.
T2 RED test `packages/api/src/host/api-source-retraction-reconciliation-claim.test.ts`. S5. route: worker. commit: 7ad1055b (RED observed before the fix; output verbatim in RECONCILE-CLAIM.log).
T3 Fix: pass the compile job observer and derive the terminal message from what the run actually did. S3, S4. route: worker. commit: 7ad1055b.
T4 Checks (`tsc --noEmit`, `pnpm run lint`, focused test), fill the log, commit. S6. route: worker. commit: 7ad1055b (behavior, tests and log); the task lines recorded here ride the docs slice after it.

## Log

L1 — "A terminal `succeeded` that ran nothing — Base: branch feat/delete-source-by-document-id @ cd028b34 (it is 5 commits ahead of main and the retraction route lives there). Branch fix/delete-compile-claims-reconciliation." followed by the S1 evidence block, S2, S3, and the deliverable A/B text quoted in S4, verbatim as given above.

L2 — Owner decisions taken while delivering T3/T4:

- A is TRUE and B's premise is FALSE. The marking phase is already reached
  (`packages/wiki/src/compiler/index.ts` `markDeletedAsOrphaned`), and the A half of the test passed
  before any fix. The defect is ONLY the terminal claim.
- `CompileResult` could not carry the marked slugs from the allowed edit surfaces, so the owner
  authorized `packages/wiki/src/utils/types.ts` (new OPTIONAL `orphanedPages`) and
  `packages/wiki/src/compiler/compile-report.ts` (`summarizeCompile` threads it). Option (B) — a
  field the public result type does not expose — was refused, and so was shipping stage-only.
- The message assertion stays STRICT (`toContain("alfa")`): the message names the marked page.
- The repository's pre-commit codebase-health gate (`fallow audit --gate new-only`) refused the first
  commit with four clone groups, and `AGENTS.md` forbids `--no-verify`. The owner authorized a pure,
  behavior-preserving move for the compile reporter: `compileReporterFor`/`guarded` live in
  `compile-observer.ts` and `run.ts` deletes its local copies (its per-dimension echo travels as the
  `onStage` hook). The other groups were deduped inside the new files, and the new suite now runs the
  wiki dimension alone with a seeded `stack_documents` row, so it copies no kg-doubles bootstrap
  from `api-source-retraction-both-dimensions.test.ts`.
- Evidence, before/after tuples and every check: `RECONCILE-CLAIM.log`. Full suite not run — CI is the
  gate of record. No push.
