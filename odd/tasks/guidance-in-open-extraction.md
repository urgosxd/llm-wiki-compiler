# guidance-in-open-extraction

Branch: `feat/guidance-in-open-extraction` · Base: `main` @ `f6cafc3270ee0bb946d289779bfb655edaaeb38e`
Render in the OPEN extraction prompt the same type guidance/descriptions/examples the strict path renders, keeping the open contract open.

## Specs

S1. The OPEN extraction prompt built by `buildOpenExtractionPrompt` (`packages/llmwiki-kg/ts/src/core/graph-prompt.ts`, called from `openChunkTriplets` in `packages/llmwiki-kg/ts/src/core/graph-extraction.ts`) MUST render the same `typeGuidance` block the strict path (`buildExtractionPrompt`) renders — described entity types, described relationship types, and the admitted examples block — from the vocabulary actually in use: the Stack's ontology when available, or the default ontology resolved upstream when no ontology is declared (no new fallback inside the builder).

S2. The guidance block renders after the `Catalog (orientation only)` line (the `{catalog}` slot) and before the budget instruction and chunk text. The strict path's rendered bytes MUST NOT move.

S3. The contract stays OPEN: the relation type remains a free string (no enum) in `buildOpenToolSchema`; entity types and predicates outside the catalog are still admitted (`admitOpenTriplets`); guidance is orientation only. Do not convert open to enum/strict.

S4. Byte-identity: when no descriptions are available (ontology undefined, or an ontology whose entity and relationship descriptions make `typeGuidance` return ""), the open prompt MUST be byte-identical to its base `f6cafc32` rendering.

S5. Deterministic tests (RED→GREEN): (a) guidance present in the open prompt (description lines + examples rendered from an ontology that carries descriptions); (b) the open contract still accepts an off-catalog type; (c) the open prompt without descriptions stays byte-identical to the base literal captured verbatim at `f6cafc32` (no test reads git history). Existing invariant test `prompt-guidance.test.ts` ("keeps the open contract prompt free of the guidance") is superseded and rewritten to assert guidance reaches the open route prompt. No open-prompt byte-pin exists elsewhere in the repo.

S6. Docs describing the open prompt/contract are updated in the same change: `docs/configuration/stack-ontology.mdx` (the line "The `open` path gains no guidance."), `docs/ingest-api-contract.md` (`ontology_contract` open description, both index and per-document sections), and `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md` (register the open-prompt change). No content-pin test or gate is added.

S7. Gates: `tsc --noEmit`, `typecheck:tests`, `typecheck:kg`, `typecheck:foundation`, `lint`, `FALLOW_BASE=f6cafc32 fallow:ci`, `fallow:kg`, `build`, and the full suite (`PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) compared against base `f6cafc32` (1449 passed | 4 skipped files; 10451 passed | 5 skipped tests; 0 failed). Baselines (`test-typecheck-baseline.json`, `eslint-baseline.json`, `dupes-baseline.json`) are never edited; no `--no-verify` / `HUSKY=0`.

## Tasks

- [x] T1 Author this feature document (S1–S7) — Route: gentle-ai-worker + ship — Commit: pending close-out
- [ ] T2 Render type guidance in the open extraction prompt with tests and docs (S1–S6) — Route: gentle-ai-worker + gentle-ai-verify + ship — Commit: pending close-out
- [ ] T3 Independent feature verification and close-out (S1–S7) — Route: gentle-ai-verify + gentle-ai-worker + ship — Commit: pending close-out

## Log

L1 (Manager assignment, verbatim):

Project assignment for branch feat/guidance-in-open-extraction:

Implement UNIT 1 — render the type guidance/descriptions/examples in the OPEN extraction path too. Base: `main` @ `f6cafc3270ee0bb946d289779bfb655edaaeb38e`. Own branch/worktree `feat/guidance-in-open-extraction`, **no push**, do not touch other branches/checkouts.

## Evidence that motivates it (real-model probe, 7 calls)
In the OPEN path (`buildOpenExtractionPrompt` at f6cafc32) the extractor emits **inverted directions** (`Activo PRECEDES firma`, `Activo TRIGGERS 'successful document signing'` for the text 'estado Activo tras la firma'), and the prompt is **4013 chars shorter with 0 description lines**. In the STRICT path (`buildExtractionPrompt` + tool enum, with Type guidance = description lines + examples) the same fixtures come out **direction-consistent** (`firma TRIGGERS activo`, `signature TRIGGERS activo`, `collaborator HAS_STATE Activo`). Guidance exists at `core/graph-prompt.ts` (typeGuidance `:534-548`, describedLines `:485-493`, exampleBlock `:518-531` per earlier report) and descriptions in `core/default-ontology-descriptions.ts`; vocabulary at `core/default_ontology.ts` / per-stack `stacks.ontology`.

## Required outcome
- Make the **OPEN route prompt** (`buildOpenExtractionPrompt` and whatever call site builds it — verify file:line first) render **the same typeGuidance / description lines / examples** the strict path renders, from the vocabulary actually in use (the default ontology when no ontology is declared, or the stack's ontology when available).
- **Keep the contract OPEN**: the relation type stays a free string (no enum) and types outside the catalog are still admitted; guidance is orientation only. Do NOT convert open to enum/strict.
- Byte-pins of the open prompt must be **re-scoped/documentation updated** where they pinned exact bytes (state which files and why).
- **Deterministic tests (RED→GREEN):** guidance present in the open prompt (descriptions + examples rendered), the open contract still accepts an off-catalog type, and the prompt without descriptions stays identical to before (byte-identity when no descriptions available, if that was the previous invariant).

## ODD duties
- Feature doc `odd/tasks/guidance-in-open-extraction.md` (2–3 line header; `## Specs` numbered `S#`; `## Tasks`; `## Log` with L1 = this request verbatim). Commit slices ~400 lines, Conventional Commits, tests+docs with behavior. Update the docs that describe the open prompt/contract.
- Never touch `test-typecheck-baseline.json` / `eslint-baseline.json` / `dupes-baseline.json`; never `--no-verify` / `HUSKY=0`; no generic graph mutation. If `fallow:kg`/`fallow:ci` flags duplication, report it (do not refresh the baseline blindly).

## Gates + verification (report counts/exits/run dir)
- `tsc --noEmit`, `typecheck:tests` (expect the two known base entries), `typecheck:kg`, `typecheck:foundation`, `lint` (expect only base max-lines), `FALLOW_BASE=f6cafc32 fallow:ci`, `fallow:kg`, `build`.
- **FULL SUITE** `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` detached, vs base **f6cafc32 (1449 passed | 4 skipped (1453) files; 10451 passed | 5 skipped (10456) tests; 0 failed)** — retain run dir + path; never run vitest concurrently. Also report RED→GREEN counts.
- Report: HEAD sha, git log 45f3c0bd..HEAD / f6cafc32..HEAD, diff --stat, clean?, the exact change (file:line), tests, gates, full suite counts + run dir, FAILED/SKIPPED/UNPROVEN, Risk.

Manager supervises project scope and assignment boundaries; you own technical decisions and orchestration of execution. Herdsman automatically hands every completed direct-work response to the Manager role while this assignment remains active. If no Manager is available, the handoff remains pending until a Manager can receive it. After successfully delegating or continuing managed Agent work, the herd run owns that handoff until it settles; summarize outcome, validation, and important unresolved points in your response.

Undelivered project handoffs survive Manager absence. Once delivered, they are not automatically replayed to later Managers. Settlement is nonterminal; do not infer project closure from runtime state.

L2 (T1 closure, gentle-ai-worker): closed T1 — authored `odd/tasks/guidance-in-open-extraction.md` verbatim from the assignment (header + S1–S7 + T1–T3 + L1). Slice boundary: this work unit is the feature document only; no source, test, or doc file was touched. Convention-gate outcome: no project skill applied (no `docs/` tree edit; `skill_resolution: none`; see S1–S7). Byte-pins to re-scope for T2: none exist in the repo for the open prompt — the only open-prompt invariant is the superseded test `prompt-guidance.test.ts` ("keeps the open contract prompt free of the guidance"), while strict-path pins stay untouched. Evidence: `test -f odd/tasks/guidance-in-open-extraction.md && grep -c '^S[0-9]' odd/tasks/guidance-in-open-extraction.md` → exit 0, count 7; `wc -l` → 56 lines (measured on the authored file before this closure edit; 58 after ticking T1 and appending L2). Next step: T2 (render type guidance in the open extraction prompt with tests and S6 docs).
