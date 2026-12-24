# Extraction vocabulary precision

Base: `72ca4c722b5de746b5c2342829a2c57628111da3` (`main`) · Branch: `feat/extraction-vocabulary-precision-impl` · Status: in progress

## Specs

S1. Verbatim, from the assignment DECISIONS: "**B + `strict`: CONDITIONAL DEFAULT.** Absent `ontology_contract` resolves to **`open` when the stack has a declared ontology** (byte-identical to today: the pinned `ingest-ontology.test.ts:239-248, :285-320` stay as they are) and to **`strict` when the stack has NO ontology** (the default vocabulary as an enum + admission filter; refused triplets not admitted). Resolve it where `stack_ontology` is known; document the conditional default. `ontology_contract=open`/`strict`/`persist` remain explicit."

S2. Verbatim, from the assignment DECISIONS: "**Default vocabulary must cover the families the user uses today through `open`** — beyond `STATE`, `PRECONDITION`, `ORDER` (entities; EVENT already exists) and relations `CONTAINS`, `ACTS_IN`, `CHECKS`, `MONITORS`, `SEQUENCES`, `PRECEDES`, `TRIGGERS`, **also add `CONSTRAINS` and `DEFINES`** (the user's current data: `ACTS_IN`, `CONTAINS`, `CONSTRAINS`, `DEFINES`, `PART_OF`) — otherwise the flip would close their stack and drop edges that come out today. **Document the final list.** Each new type gets a 'when to use' description and domain/range constraints where meaningful; generic relations (`PART_OF`/`HAS`/`IS_A`) documented as genuine-structural only. Keep `defaultOntology()`'s shape stable; add description carriers cleanly (optional `entityTypeDescriptions`/`relationshipTypeDescriptions` on the ontology declaration, projected onto `Ontology`, round-tripped through `StoredOntology`/`toStoredOntology`, rendered into `EXTRACTION_PROMPT` with examples — the tool enum shows names only)."

S3. Verbatim, from the assignment DECISIONS: "**Normalisation alias**: minimal shared alias fold `IS_PART_OF → PART_OF` in the single normalisation used by both parser and `validateOntology` (raw predicate preserved)."

S4. Verbatim, from the assignment DECISIONS: "**`replace-extraction.ts:86` hardcoded `open` is OUT of scope** — do not touch; if the conditional default does not cover it, note it as a pending decision."

S5. Verbatim, from the assignment DECISIONS: "**Document** how a declared stack opts into `strict` (`ontology_contract=strict`) and what it gains (enum filter + when-to-use guidance + constraints); **record option A (closed also for declared stacks) as a future decision with migration notes — not now.**"

S6. Verbatim, from the assignment "## Tests (deterministic, RED first)": "New vocabulary/constraints validate; closed enum schema contains the new types incl. CONSTRAINS/DEFINES; conditional default: declared-ontology stack → open (today's behaviour pinned), no-ontology stack → strict with the default enum (unknown type refused, nothing admitted); `ontology_contract=open` explicit still selectable; alias `IS_PART_OF` folds to `PART_OF` (raw preserved); descriptions round-trip through StoredOntology and render into the prompt; pinned prompt fixture updated; existing declared-stack tests unchanged."

S7. Verbatim, from the assignment "## Docs & gates": "`docs/configuration/stack-ontology.mdx` (final vocabulary list, conditional default, how to opt into strict, what it gains, option A future note), `docs/ingest-api-contract.md`, `docs/ingest-lint-contract.md` if it states the vocabulary, openapi if the route description carries the contract enum/behaviour, `docs/mcp-payload-pins.md` if a pin moves, prompt fixture, new feature doc `odd/tasks/extraction-vocabulary-precision.md` (S#/T#/Log, Engram mirror). Hard limits: no `addNode/addEdge/removeNode/removeEdge/updateEdge`; `test/no-generic-graph-mutation.test.ts` green; `graph_events` append-only; no direct `ontology_*` CRUD; refusals write nothing. Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `typecheck:tests` (its two base entries only), `lint` (base red 10/7 untouched files, 0 in changed files), `FALLOW_BASE=72ca4c72 pnpm run fallow:kg` and `fallow:ci` 0 introduced with >0 files compared, focused suites (vitest serial). Conventional commits. Do NOT edit the census inventory or any baseline. **Full suite** `turbo run test --filter=//` detached, run dir retained + reported, compared against base `72ca4c72` (1444 files / 10363 tests, 10358 passed, 5 skipped, 0 failed, exit 0)."

## Tasks

| T# | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S2 | gentle-ai-worker | pending | pending close-out |
| T2 | S3 | gentle-ai-worker | pending | pending close-out |
| T3 | S2, S6 | gentle-ai-worker | pending | pending close-out |
| T4 | S1, S6 | gentle-ai-worker | pending | pending close-out |
| T5 | S4, S5, S7 | gentle-ai-worker | pending | pending close-out |
| T6 | S6, S7 | gentle-ai-verify | pending | — (verification-only: verdict + verified head) |

## Log

L1 (assignment, verbatim):

Project assignment for branch feat/extraction-vocabulary-precision-impl:

Implement the extraction-vocabulary precision unit (a previous Lead session for `feat/extraction-vocabulary-precision` verified the facts and stopped for a decision; it never wrote code — you start fresh on a new branch). Base `main` @ `72ca4c722b5de746b5c2342829a2c57628111da3`, own branch/worktree off it, **no push**, do not touch the primary checkout / `main`; never touch `test-wiki-agent` (5322f43), `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`, no prod DB.

## Verified facts (file:line — re-verify quickly)
- Default vocabulary `packages/llmwiki-kg/ts/src/core/default_ontology.ts`: `DEFAULT_ENTITY_TYPES` :106-125 (18), `DEFAULT_RELATIONSHIP_TYPES` :147-168 (20, `TRIGGERS` bare), `DEFAULT_CONSTRAINTS` :219 (module-private, only 3 of 20; `PART_OF/HAS/IS_A/USED_BY/USED_FOR` deliberately unconstrained :202-207); `withDefaultVocabulary` :282-285 widens entity types only. `Ontology` (`ontology.ts`) has NO description carrier; `validateOntology` :463-482.
- Per-stack ontology: `stacks.ontology` jsonb; `withDefaultVocabulary(readStackOntology(stored) ?? defaultOntology())` in `packages/wiki/src/dimensions/kg/index.ts:435-444` and `compile-chunks.ts:583-587`. No env var configures types.
- `INGEST_CONTRACTS = ["open","strict","persist"]` (`models.ts:272`); defaults: KG extract route **`?? "open"`** (`routes/ingest/request.ts:183`), host ingest `persist` (`packages/api/src/host/api-ontology-contract.ts:67`), wiki dimension `options.contract ?? "persist"` (`kg/index.ts:1046`).
- `chunkTriplets` (`graph-extraction.ts:264`): `contract === "open"` → `openChunkTriplets` (free-string `orientationTypeField`, no enum), else `buildToolSchema(ontology)` (`constrainedTypeField` enum). `compile-chunks.ts` `ontologyArgument` ALWAYS supplies an ontology — so today a stack WITH a declared ontology also extracts free-form; pinned by `routes/ingest-ontology.test.ts:239-248` (`ALIEN_CONSTRUCT` kept under default) and `:285-320` ("production path is open").
- Type normalisation `raw.trim().replaceAll(" ", "_").toUpperCase()` (`graph-parse.ts:32-33,44-45`): "is part of" → `IS_PART_OF` ≠ `PART_OF` → `UNKNOWN_RELATIONSHIP_TYPE` under a declared ontology (`ontology.ts:606`). Prompt `EXTRACTION_PROMPT` (`graph-prompt.ts:446-452`) has no examples and no per-type guidance; cap 20 (:472); prompt fixture `extraction-prompt.fixture.ts:19-28`.

## DECISIONS (owner/Chief/Manager — implement as stated)
- **B + `strict`: CONDITIONAL DEFAULT.** Absent `ontology_contract` resolves to **`open` when the stack has a declared ontology** (byte-identical to today: the pinned `ingest-ontology.test.ts:239-248, :285-320` stay as they are) and to **`strict` when the stack has NO ontology** (the default vocabulary as an enum + admission filter; refused triplets not admitted). Resolve it where `stack_ontology` is known; document the conditional default. `ontology_contract=open`/`strict`/`persist` remain explicit.
- **Default vocabulary must cover the families the user uses today through `open`** — beyond `STATE`, `PRECONDITION`, `ORDER` (entities; EVENT already exists) and relations `CONTAINS`, `ACTS_IN`, `CHECKS`, `MONITORS`, `SEQUENCES`, `PRECEDES`, `TRIGGERS`, **also add `CONSTRAINS` and `DEFINES`** (the user's current data: `ACTS_IN`, `CONTAINS`, `CONSTRAINS`, `DEFINES`, `PART_OF`) — otherwise the flip would close their stack and drop edges that come out today. **Document the final list.** Each new type gets a 'when to use' description and domain/range constraints where meaningful; generic relations (`PART_OF`/`HAS`/`IS_A`) documented as genuine-structural only. Keep `defaultOntology()`'s shape stable; add description carriers cleanly (optional `entityTypeDescriptions`/`relationshipTypeDescriptions` on the ontology declaration, projected onto `Ontology`, round-tripped through `StoredOntology`/`toStoredOntology`, rendered into `EXTRACTION_PROMPT` with examples — the tool enum shows names only).
- **Normalisation alias**: minimal shared alias fold `IS_PART_OF → PART_OF` in the single normalisation used by both parser and `validateOntology` (raw predicate preserved).
- **`replace-extraction.ts:86` hardcoded `open` is OUT of scope** — do not touch; if the conditional default does not cover it, note it as a pending decision.
- **Document** how a declared stack opts into `strict` (`ontology_contract=strict`) and what it gains (enum filter + when-to-use guidance + constraints); **record option A (closed also for declared stacks) as a future decision with migration notes — not now.**

## Tests (deterministic, RED first)
New vocabulary/constraints validate; closed enum schema contains the new types incl. CONSTRAINS/DEFINES; conditional default: declared-ontology stack → open (today's behaviour pinned), no-ontology stack → strict with the default enum (unknown type refused, nothing admitted); `ontology_contract=open` explicit still selectable; alias `IS_PART_OF` folds to `PART_OF` (raw preserved); descriptions round-trip through StoredOntology and render into the prompt; pinned prompt fixture updated; existing declared-stack tests unchanged.

## Docs & gates
`docs/configuration/stack-ontology.mdx` (final vocabulary list, conditional default, how to opt into strict, what it gains, option A future note), `docs/ingest-api-contract.md`, `docs/ingest-lint-contract.md` if it states the vocabulary, openapi if the route description carries the contract enum/behaviour, `docs/mcp-payload-pins.md` if a pin moves, prompt fixture, new feature doc `odd/tasks/extraction-vocabulary-precision.md` (S#/T#/Log, Engram mirror). Hard limits: no `addNode/addEdge/removeNode/removeEdge/updateEdge`; `test/no-generic-graph-mutation.test.ts` green; `graph_events` append-only; no direct `ontology_*` CRUD; refusals write nothing. Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `typecheck:tests` (its two base entries only), `lint` (base red 10/7 untouched files, 0 in changed files), `FALLOW_BASE=72ca4c72 pnpm run fallow:kg` and `fallow:ci` 0 introduced with >0 files compared, focused suites (vitest serial). Conventional commits. Do NOT edit the census inventory or any baseline. **Full suite** `turbo run test --filter=//` detached, run dir retained + reported, compared against base `72ca4c72` (1444 files / 10363 tests, 10358 passed, 5 skipped, 0 failed, exit 0).

## Report
Branch + SHAs; the final vocabulary list with constraints and file:line; the conditional default as implemented (where resolved); the alias; the prompt guidance; RED→GREEN; docs; gates; full suite comparison; FAILED/SKIPPED/UNPROVEN; affected contract text. `Risk: item N (reason)`.
