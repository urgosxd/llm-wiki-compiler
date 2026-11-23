# cross-dimension-lint-order

Branch `feat/cross-dimension-lint-order`, base `1e46a0d2`. Each dimension lints the state its own compile produced, and nothing becomes durable in either dimension until every dimension's lint has cleared or been justified.
Writes go through `gentle-ai-worker` only. Commits on the feature branch; no push, no merge.

## Specs

**S1 — Lint after compile, per dimension, and the lint sees the compiled result.**

- **S1.1** Each dimension keeps its own compiler and its own linter: KG = `lintKgStack` (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:130-143`), reached for the wiki dimension through the existing `classifyThreats` seam (`packages/wiki/src/dimensions/coordinator.ts:777`). No new linter is written and no rule is duplicated.
- **S1.2** The verdict is computed over the state the compile produced, never over the pre-existing graph. Today: the KG gate (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:295`) runs before extraction (`:299`) and before the first write (`:302`); and the coordinator computes its verdict at `:789` from `classifyThreats?.(input) ?? []`, which no production caller supplies (`packages/wiki/src/services/ingest/service.ts:84-89`).
- **S1.3** A cost increase is measured and reported, never silently absorbed: once the lint runs after the compile, a refused document has already paid the extraction spend. The number goes in the Log.

Verbatim requirement: *"Cada lint de cada dimensión corre después de cada compilación, la compilación cambia cada dimensión y el lint ve cómo quedó cada dimensión, cada dimensión tiene su linter y su compiler, solo hay high en KG, si se elige no justificar el HIGH de KG se hace rollback de ambas dimensiones."*

**S2 — The mechanism is a hold across dimensions, not an undo of durable rows.**

- **S2.1** Nothing durable may exist in either dimension before every dimension's lint has cleared or been justified. A review verdict rolls back the single transaction that carries both dimensions' writes (`coordinator.ts:336-357`): both are undone together, or neither. No compensating DELETE is written, and none is acceptable.
- **S2.2** The review refusal is not a transient failure and must not be retried by `attemptWithRetry` (`coordinator.ts:372-400`). A test asserts exactly one attempt.
- **S2.3** The review hold is persisted only after the rollback, in its own transaction, and `IngestBlockedByThreat` / `IngestBlockedByVerdict` keep their existing shape and payload.

**S3 — A refusal leaves nothing written, in BOTH dimensions.**

Proven by database fingerprint, never by the absence of an exception: `stackFingerprint` (`packages/llmwiki-kg/ts/src/routes/ingest-harness.ts:334`) for the KG tables and an existing wiki reader for the wiki pages. No second fingerprint helper is built.

**S4 — The HIGH branch is KG-only, and the wiki dimension must not appear to block.**

No production rule in either package declares `threat: "HIGH"` (`lint-stack.ts:100-107`; `threatForSeverity` maps `error` -> `MEDIUM`, `packages/foundation/src/lint-threat.ts:89-97`), and no production caller supplies `classifyThreats`. The wiki dimension contributes no HIGH producer and must not be modelled as one; a comment at the fold site states this where a reader will see it.

**S5 — The termination proof is re-established, and the honest problem named.**

The old proof: the refusal wrote nothing, so the re-run lints a byte-identical state, so the same content yields the same `kgf:` id and the acceptance matches. The new dependency: the compile now runs before the refusal, and the compile runs a model. `deriveFindingId` hashes `[stackId, rule, class, subject, message, occurrence]` (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:82-86`) and `stampFindingIds` assigns `occurrence` from the report's own order (`:100-111`), so both the compile's output and the lint's row order feed the id. Measure: (a) two lints of one identical state produce identical ids; (b) whether the detectors impose a deterministic row order; (c) two compiles of one document produce an identical entity/relationship set, only if a provider is available — otherwise say so. If they differ, the escape would require re-justifying a finding the human already approved: that is a product decision, reported as such, never smoothed into "at the cost of re-extraction".

**S6 — `accept_finding`'s `subject_ambiguous` refusal is live only if HIGH becomes reachable.**

`mcp/accept-finding.ts` refuses a row-anchored `kg.orphan-entity` finding whose subject names != 1 row. This change adds no HIGH producer (S4), so it does not make HIGH reachable and that escape is untouched; the Log states this with its evidence rather than leaving it as a note.

**S7 — Environment and gate.**

Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`. One gate run at a time. Gate of record on the handed-off head: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset, nothing committed after the gate. Base `1e46a0d2` = 1084 passed + 5 skipped files / 7944 passed + 12 skipped tests; every delta accounted per test file, and the base named in the report.

## Tasks

- **T1** | S1.2, S2.2 | kg: export the gate evaluation over a caller's own transaction — `evaluateVerdictOnTransaction(tx, readFindings, stackId)` sharing one body with `readBoundVerdict`, plus the `@repo/kg` barrel re-export the wiki side needs. Behaviour-preserving: identical verdicts, identical refusal payloads. | surfaces: `packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts`, `packages/llmwiki-kg/ts/src/core-index.ts`, their test files | commit: pending
- **T2** | S1.2, S2, S3, S5 | kg compile route: extraction first, then the graph write and the lint inside one transaction, so the gate reads the compiled result; a review verdict rolls that transaction back and refuses with the existing payload. | surfaces: `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts`, `packages/llmwiki-kg/ts/src/routes/ingest/compile.ts`, their test files | commit: pending
- **T3** | S1.1, S2, S3, S4 | cross-dimension: `CommittedWrite.findings?`, the KG dimension reports its findings read from the shared transaction, the coordinator folds them with `lintVerdict` inside that transaction and rolls back on review without retrying. | surfaces: `packages/wiki/src/dimensions/coordinator.ts`, `packages/wiki/src/dimensions/types.ts`, `packages/wiki/src/dimensions/kg/index.ts`, their test files | commit: pending
- **T4** | S5, S6 | measurement of the termination proof and its documentation. | surfaces: `odd/tasks/cross-dimension-lint-order.md` | commit: pending

## Log

**L1** — human request, verbatim: *"Cada lint de cada dimensión corre después de cada compilación, la compilación cambia cada dimensión y el lint ve cómo quedó cada dimensión, cada dimensión tiene su linter y su compiler, solo hay high en KG, si se elige no justificar el HIGH de KG se hace rollback de ambas dimensiones."*

**L2** — Manager assignment: LARGE tracked feature, `item 1` + `item 3` + `item 4`. "rollback de ambas dimensiones" is a requirement on the outcome (no partial write survives), not on the mechanism; a hold is preferred over an undo of committed rows. Only the KG can emit HIGH; do not invent a wiki HIGH. Do not push, do not merge.

**L3** — evidence gathered before this document was written (read-only, path:line):
- `ingestDimensions` order: `coordinator.ts:755-808` = prepareEveryDimension `:770` -> classifyThreats `:777` -> lintVerdict `:789` -> blockOnVerdict `:790-797` -> commitOrReport `:799` -> runProjections `:801`.
- `commitInOneTransaction` (`coordinator.ts:336-357`) opens ONE `db.transaction`, binds `app.stack_id` transaction-locally, and hands the same `{tx}` to every dimension's `commit`.
- The KG dimension's `prepare` runs the model extraction (`packages/wiki/src/dimensions/kg/index.ts:886`) and writes nothing; its `commit` writes the graph on `scope?.tx` (`:909-925`, `writeGraph` joins the caller transaction at `:510-513`). The transaction therefore never spans a model call, only SQL.
- `lintKgStack(tx, stackId)` reads only through its handle (`lint-stack.ts:130-143`, no connection factory under `core/lint/`), so on that transaction it sees the just-written, uncommitted rows. Capability exists; only ordering is wrong.
- `readBoundVerdict` opens its OWN transaction through `run(...)` (`verdict-gate.ts:158-171`) instead of joining a caller's — that is the blocker to fix.
- Boundary ratchet: `no-restricted-imports` counts import declarations, not specifiers (`eslint.config.mjs:149-155, 292`; `eslint-baseline.json:135` records 3 for `kg/index.ts`, which holds 3). Growing an existing declaration keeps the count flat; a new specifier path would fail the gate.

**L4** — Lead decision (architecture): the verdict is computed **inside** the one transaction that carries both dimensions' writes, after those writes, from findings each dimension reports for itself. The KG dimension's `commit` returns the findings `lintKgStack` reads on `scope.tx`; the coordinator re-folds them with `lintVerdict` (it must not consume `lint-stack.ts`'s own verdict vocabulary — a confinement test forbids naming it outside `verdict-gate.ts`, `lint-stack.ts:109-112`). A review verdict rolls the transaction back, so no durable row exists in either dimension: that is S2's hold in its strongest available form and it is strictly safer than a compensating delete, which S2.1 forbids. The alternative — linting the KG's in-memory prepared handle before any write — was rejected because it would require a second set of detectors duplicating `lintKgStack`'s five rules.
