# Divergence admission (P1) and extraction absence (P2) — semantic contradiction engine
Branch `fix/divergence-and-absence`, base main `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`. Diagnosis: `odd/tasks/semantic-contradiction-gaps.md` @ `97d8d778` (G1, G2). Two coordinated changes to the contradiction engine: P1 admits a divergence (partial_conflict) conservatively; P2 stops rounding an unspecified property to positive/asserted. Verification budget: ≤ 9 billed vendor calls.

## Specs

### S1 — P1, the divergence admission, verbatim

```markdown
## P1 — admit the divergence, CONSERVATIVELY

Implement: declare cardinality in the state; reword the `partial_conflict` criterion (`core/semantic/questions.ts:158-240`); admit `partial_conflict` as reportable (`severity.ts:66-68,120-126` / `policy.ts:119-160`) **WITHOUT equalling it to `direct_contradiction`**:
- **HIGH/severe stays reserved for `direct_contradiction` with confidence ≥ 0.7** — do not move that gate;
- **`partial_conflict` reports only with an explicit confidence threshold, and its severity band must be LOWER than `severe`** — choose the band from the code (see the band scale and `SEVERITY_OF_BAND` / `judgedThreat`) and TELL ME the value you chose and why.

Update **S17** of `contradiction-engine.md` with the decision and its reason. Tests: a scripted-double state test + a `keepsFinding` test.
```

### S2 — P2, the phantom claim, verbatim

```markdown
## P2 — the phantom claim

Add an absence clause to the two extraction prompts (`core/graph-prompt.ts:391-394`, `:566-572`) and give `polarity`/`modality` a `'not stated'` value (`:353`) so "not specified" is not rounded to positive/asserted. If a `'not stated'` value is impossible because of the DB CHECK or the type union, say so and propose the smallest honest alternative rather than inventing a value that the schema rejects. Test: a structural assertion on the prompt.
```

### S3 — The verification and the billed-call budget, verbatim

```markdown
## Verification (the 9 calls)

- (a) P1: the authored probe C1+C2 — the two claims injected, **2 `decide()`** — and show that C2 now produces a verdict different from `insufficient_information` (or, if it does not, say so plainly — that is a measurement, not a failure to hide).
- (b) P2: 5 extractions (c5, c1-a, c1-b, c3-a, c3-b) + 2 `decide()` = 7 — show whether c5 still produces the phantom claim, and that C1/C3 still produce what they produced.
- Report the exact number of billed calls actually made, per family.
```

The BUDGET bullet of `## Hard rules`, verbatim:

```markdown
- **BUDGET: ≤ 9 billed calls total** — (a) P1 verification: the authored probe C1+C2 = **2 decide()**; (b) P2 verification: **5 extractions** (c5, c1-a, c1-b, c3-a, c3-b) + **2 decide** = **7**. If you need more, STOP and ask with the exact number.
```

### S4 — The hard rules, verbatim

The two remaining bullets of `## Hard rules`, verbatim:

```markdown
- **Do NOT touch the primary checkout of `llm-wiki-compiler`** (dirty=no, untracked=0 at `917d5ff7`; four CERTIFIED records depend on it). Do not touch the core `test-wiki-agent`, `pairs/llmwiki-agentdoc`, `AgentDocumentor`. **Do NOT read the corpus volumes `testenv-probe_corpus-12_*`** — they are evidence.
- No push, no merge, no rebase, no force, no `--no-verify`, no `HUSKY=0`. `lint`/`typecheck:tests` red at base — pre-existing, never absorbed.
```

### S5 — The deliverable, verbatim

```markdown
## Deliverable

Per P: diff, RED/GREEN tests, suites with counts and exit codes; the billed-call tally; spec updates (S17 and any P2 spec); the chosen severity band for `partial_conflict`; `git status --short` of the primary empty at `917d5ff7`; branch head; FAILED/SKIPPED/UNPROVEN. Leave the open findings untouched.
```

### S6 — The chosen severity band for `partial_conflict`

Chosen band: `moderate` (`PARTIAL_CONFLICT_SEVERITY_BAND`, `packages/llmwiki-kg/ts/src/core/contradiction/severity.ts:110`), the ceiling at which `assessSemanticConflict` clamps a `partial_conflict` assessment (`core/semantic/assess.ts:300,406`). Explicit reporting threshold: `0.7` (`PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE`, `severity.ts:101`), equal to `DEFAULT_REPORTED_CONFIDENCE_THRESHOLD` (`severity.ts:83,92`), no lowering.

Reason, from the code: `SEVERITY_BANDS = ["none","low","moderate","severe","critical"]` (`core/semantic/questions.ts:78`) makes `moderate` the band immediately below `severe`; `SEVERITY_OF_BAND.moderate = "warning"` (`core/lint/semantic-judgement.ts:78`) while `severe`/`critical` read `error`, and `judgedThreat` emits `HIGH` only when severity is `error` and confidence >= the reported threshold (`semantic-judgement.ts:131`). So `moderate` is the highest band whose reading cannot make a `partial_conflict` `HIGH`/blocking, and it keeps the policy escalation at `severe` (`core/semantic/policy.ts:144-146`) out of reach. `keepsFinding` enforces the gate fail-closed: a `partial_conflict` reports only at confidence >= 0.7 with a defined band strictly below `severe` (`severity.ts:158-168`).

### S7 — P2 honest alternative (nullable-in-required, no 'not stated' literal)

S2 asked for an absence clause in both extraction prompts and a `'not stated'` value on `polarity`/`modality`. **The `'not stated'` value is impossible**, so it was not invented:

- the database CHECKs admit only the closed vocabularies — `packages/llmwiki-kg/db/schema.sql:563` (`polarity is null or polarity in ('positive','negative')`) and `:567` (`modality is null or modality in ('asserted','possible','required','prohibited')`) — so a `'not stated'` value cannot be stored;
- `POLARITIES`/`MODALITIES` (`core/claim-force.ts:39,42`) validate the same closed lists and `claimForceOf` throws `UnadmittedForceError` for anything outside them;
- `core/graph-parse.ts:210-217` catches that error and DROPS the whole triplet, so an unadmitted force costs the fact, not only the force;
- the claim type union is closed too: `core/semantic/types.ts:81,83` (`polarity: "positive" | "negative"`, `modality: "asserted" | "possible" | "required" | "prohibited"`);
- the two halves are a matched pair: a HALF-stated force (one present, one null/absent) is refused by `claimForceOf` and drops the triplet, so the wording must tell the model to answer `null` for BOTH together.

Chosen honest alternative (Option B — nullable-in-required), implemented:

1. **Absence clause, same bytes in both prompts** (`ABSENCE_CLAUSE`, `core/graph-prompt.ts:439`, interpolated into `EXTRACTION_PROMPT` at `:448` and `OPEN_EXTRACTION_PROMPT` at `:627`), exact text:

```text
A relation or attribute the text does not assert must NOT be emitted: do not connect an entity to a type or property the text leaves unspecified. An explicitly stated denial is still a relation: emit it with polarity "negative". When the text states no polarity or modality force, answer null for polarity and modality together instead of rounding to positive/asserted.
```

2. **Nullable force fields** — `polarity` `{ type: ["string","null"], enum: ["positive","negative",null] }` (`graph-prompt.ts:365-373`) and `modality` `{ type: ["string","null"], enum: ["asserted","possible","required","prohibited",null] }` (`:374-382`), whose descriptions say to answer `null` for polarity AND modality together when the text states neither force, and never to guess a force.
3. **`required` stays complete** (`["type","polarity","modality"]`) because OpenAI strict mode rejects a schema whose objects leave a property optional, and two tests pin `required === Object.keys(properties)` for every `$def`: `core/llm/strict-mode.test.ts:192-205` and `core/ontology-prompt-wiring.test.ts:134-145`. Making the fields optional was never an option; `null` inside a required field is what keeps the schema strict-mode legal and the answer honest.
4. **Persistence is NULL, not affirmation** — `claimForceOf(null, null)` returns `undefined`, so `tripletRelationship` omits the force (`core/graph-extraction.ts:506-514`) and `forceColumnsOf` (`core/relationship-edge-slot.ts:71`) writes NULL: absence is stored as absence.
5. **Incidental repair on the same surface** — `buildOpenToolSchema` had dropped `polarity`/`modality` from `Relation.properties` while `Relation.required` still named them; the open schema now spreads them, so the open contract carries the same nullable force fields as the strict one.

No `'not stated'` literal appears anywhere; `POLARITIES`/`MODALITIES`, `claim-force.ts`, the DB schema and migrations are untouched. This prompt departure is registered in `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md` §2d (tracked in this clone at that package-relative path) and recorded here, in S7.

Evidence (observed in the T3 work unit): `core/graph-prompt-absence.test.ts` (11 tests, real builders and the real parse/extract path) RED = 5 failed | 6 passed (11), exit 1 before the change; GREEN = 11 passed (11), exit 0 after; the focused six-file command = 6 files, 84 tests passed, exit 0; `typecheck:kg` = 785 files, 0 diagnostics, exit 0; `lint` = exit 1 with the 10 pre-existing violations in 7 untouched files and none in the three touched/created files. The null-forced triplet parses without being dropped and the extracted relationship carries no polarity/modality, so the columns persist NULL.

## Tasks

T1 — create this feature document — S1-S5 — route: worker — commit: pending close-out
T2 — P1: cardinality in the semantic state, partial_conflict criterion reworded, partial_conflict reportable with its own lower band and explicit threshold, S17 updated — S1, S6 — route: worker — commit: pending close-out — status: done
T3 — P2: absence clause in both extraction prompts, nullable polarity/modality answered null/null together (no 'not stated' literal), structural prompt test — S2, S7 — route: worker — commit: pending close-out — status: done
T4 — verification probes under /tmp: authored C1+C2 decide probe (2 calls) and extraction probe (5 extractions + 2 decide = 7 calls) — S3 — route: verify — commit: pending close-out
T5 — final gates, suite counts, deliverable report, git status of the primary at 917d5ff7 — S4, S5 — route: verify — commit: pending close-out

## Log

### L1 — the Manager's assignment, verbatim

```text
Project assignment for branch fix/divergence-and-absence:

The owner approved the engine package. YOUR HALF is **P1 (G1, divergence) + P2 (G2, phantom claim)**: code, then verification with a HARD budget of **≤ 9 billed calls total**. Base `main` = `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`. Work in this linked worktree only.

Read first: `odd/tasks/semantic-contradiction-gaps.md` on branch `fix/semantic-contradiction-gaps` @ `97d8d778` — it has the diagnosis with `file:line` for G1 and G2. Do not re-derive it.

## Hard rules

- **Do NOT touch the primary checkout of `llm-wiki-compiler`** (dirty=no, untracked=0 at `917d5ff7`; four CERTIFIED records depend on it). Do not touch the core `test-wiki-agent`, `pairs/llmwiki-agentdoc`, `AgentDocumentor`. **Do NOT read the corpus volumes `testenv-probe_corpus-12_*`** — they are evidence.
- No push, no merge, no rebase, no force, no `--no-verify`, no `HUSKY=0`. `lint`/`typecheck:tests` red at base — pre-existing, never absorbed.
- **BUDGET: ≤ 9 billed calls total** — (a) P1 verification: the authored probe C1+C2 = **2 decide()**; (b) P2 verification: **5 extractions** (c5, c1-a, c1-b, c3-a, c3-b) + **2 decide** = **7**. If you need more, STOP and ask with the exact number.
- **Credentials**: the attributed exception stands — read once the values needed, **never print them** (not in reports, not in logs), pass them only to the probe process, write nothing into any repo. If a probe needs them, run it OUTSIDE the four protected trees (under `/tmp`). If you would need the testenv venue, STOP and ask — the Orchestrator of the pair owns that environment.

## P1 — admit the divergence, CONSERVATIVELY

Implement: declare cardinality in the state; reword the `partial_conflict` criterion (`core/semantic/questions.ts:158-240`); admit `partial_conflict` as reportable (`severity.ts:66-68,120-126` / `policy.ts:119-160`) **WITHOUT equalling it to `direct_contradiction`**:
- **HIGH/severe stays reserved for `direct_contradiction` with confidence ≥ 0.7** — do not move that gate;
- **`partial_conflict` reports only with an explicit confidence threshold, and its severity band must be LOWER than `severe`** — choose the band from the code (see the band scale and `SEVERITY_OF_BAND` / `judgedThreat`) and TELL ME the value you chose and why.

Update **S17** of `contradiction-engine.md` with the decision and its reason. Tests: a scripted-double state test + a `keepsFinding` test.

## P2 — the phantom claim

Add an absence clause to the two extraction prompts (`core/graph-prompt.ts:391-394`, `:566-572`) and give `polarity`/`modality` a `'not stated'` value (`:353`) so "not specified" is not rounded to positive/asserted. If a `'not stated'` value is impossible because of the DB CHECK or the type union, say so and propose the smallest honest alternative rather than inventing a value that the schema rejects. Test: a structural assertion on the prompt.

## Verification (the 9 calls)

- (a) P1: the authored probe C1+C2 — the two claims injected, **2 `decide()`** — and show that C2 now produces a verdict different from `insufficient_information` (or, if it does not, say so plainly — that is a measurement, not a failure to hide).
- (b) P2: 5 extractions (c5, c1-a, c1-b, c3-a, c3-b) + 2 `decide()` = 7 — show whether c5 still produces the phantom claim, and that C1/C3 still produce what they produced.
- Report the exact number of billed calls actually made, per family.

## Deliverable

Per P: diff, RED/GREEN tests, suites with counts and exit codes; the billed-call tally; spec updates (S17 and any P2 spec); the chosen severity band for `partial_conflict`; `git status --short` of the primary empty at `917d5ff7`; branch head; FAILED/SKIPPED/UNPROVEN. Leave the open findings untouched.
```

### L2 — Work-unit boundaries (parent, before the first write)

Work-unit commit boundaries for this feature are T2 and T3, both on branch `fix/divergence-and-absence`; T1, T4 and T5 add no work-unit commit. The convention gate is owned by the parent, not by any worker. The probe scripts live under `/tmp` and are never committed. The primary checkout at `/home/urgosxd/Desktop/ofk/llm-wiki-compiler` must stay clean at `917d5ff7`; nothing in this branch touches it, nor the core `test-wiki-agent`, `pairs/llmwiki-agentdoc`, `AgentDocumentor`, nor the corpus volumes `testenv-probe_corpus-12_*`.

### L3 — T1 closure

T1 is closed by this work unit with observed proof: `odd/tasks/divergence-and-absence.md` was created on branch `fix/divergence-and-absence` at the exact shape the parent specified, and read back to confirm the `## Specs` headings S1-S6 (with S6 carrying the PENDING T2 line), the five `## Tasks` rows T1-T5, and the log entries L1-L3. T1 stays at `Commit: pending close-out` because no commit exists yet: the parent owns the work-unit commit decision and T1 creates the document only, no source, no test, no commit. No slice boundary is crossed here.

### L4 — T2 closure (writer, observed proof)

T2 closed S1 and S6 with observed proof: RED `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/semantic packages/llmwiki-kg/ts/src/core/contradiction packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction` = 10 failed, 207 passed, exit 1; GREEN same command = 30 files, 217 tests passed, exit 0; `corepack pnpm run typecheck:kg` = 784 files, 0 diagnostics, exit 0. CORRECTED in L5: `corepack pnpm run lint` is exit 1, not exit 0 — 10 pre-existing violations across 7 files untouched by this change (base 917d5ff7); the exit-0 claim in this entry was wrong. Changes: state declares `predicateCardinality` (`single_valued`/`multi_valued`/`unknown`), `partial_conflict` criterion reworded, `PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE = 0.7` and `PARTIAL_CONFLICT_SEVERITY_BAND = "moderate"` with band clamp and fail-closed gate, finding sentences branch on classification while direct_contradiction wording is byte-identical, S17 of `contradiction-engine.md` updated and S6 filled. T2 stays at `Commit: pending close-out` until the parent supplies the real SHA; this unit changes no other Spec or task and does not commit.

### L5 — T2 re-verified by the successor worker session (observed proof)

The crashed session's edits were reviewed against all eight Lead decisions and re-verified here; no code change was needed, so the diff stays as it stood. Observed by this session: RED reproduced deliberately by restoring the base versions of `semantic/questions.ts`, `semantic/assess.ts`, `contradiction/severity.ts` and `lint/semantic-contradiction.ts` from `HEAD` (base 917d5ff7) with the new tests in place and running the focused command — `Test Files 3 failed | 27 passed (30)`, `Tests 10 failed | 207 passed (217)`, exit 1 (failures on `predicateCardinality` undefined, `severityBand` `severe` not clamped to `moderate`, and the `keepsFinding` truth table); the four files were then restored from a `/tmp` backup and verified by `sha256sum -c`. GREEN with the change in place: same command, `Test Files 30 passed (30)`, `Tests 217 passed (217)`, exit 0. `corepack pnpm run typecheck:kg`: `784 files checked; 0 diagnostics ... no regression`, exit 0. `corepack pnpm run lint`: exit 1, 10 violations in 7 files none of which this change touches (`document-consolidation.ts`, `kg-events/flip-certificate.ts`, `kg-events/live-projection.test.ts`, `kg-events/verdict-writers.test.ts`, `source-forget.test.ts`, `routes/reclassify/reclassify.test.ts`, `wiki/.../page-removal-retires-graph.test.ts`), therefore identical at base and pre-existing; none of the 9 files in `git diff --name-only HEAD` appears in the lint output. L4's exit-0 claim is corrected above. T2 stays at `Commit: pending close-out`.

### L6 — T3 closure (writer, observed proof)

T3 closed S2 and S7 (the S7 record of the impossible `'not stated'` literal and the chosen nullable-in-required alternative) with observed proof from this work unit. RED: the new structural test `packages/llmwiki-kg/ts/src/core/graph-prompt-absence.test.ts` (11 tests over the real builders, parser and extraction path) run alone before any source change gave `Test Files 1 failed (1)`, `Tests 5 failed | 6 passed (11)`, exit 1 — the four nullability/required failures plus the two prompt-clause failures, while the parse-path cases passed, which is the measurement that ruled out the prompt-only fallback. GREEN: the same file alone after the change gave `Tests 11 passed (11)`, exit 0; the authorized six-file command (`ontology-prompt.test.ts`, `open-extraction-contract.test.ts`, `extraction-graph.test.ts`, `llm/strict-mode.test.ts`, `ontology-prompt-wiring.test.ts`, `graph-prompt-absence.test.ts`) gave `Test Files 6 passed (6)`, `Tests 84 passed (84)`, exit 0, with both byte-for-byte prompt pins updated deliberately (`ontology-prompt.test.ts` strict prompt, `open-extraction-contract.test.ts` strict prompt) and `open-extraction-contract.test.ts` orientation assertions still green. `corepack pnpm run typecheck:kg`: `785 files checked; 0 diagnostics ... no regression`, exit 0. `corepack pnpm run lint`: exit 1 with the same 10 pre-existing violations in the same 7 untouched files as L5 and none in the three touched/created files (two violations in the new test file were fixed by extracting a shared assertion helper and splitting a describe block; a third run confirmed the count stays 10). Differential against `e07223db` on the shared builders (a `/tmp` scratch script importing the base and new `graph-prompt.ts` with `node --experimental-strip-types`, deleted afterwards with its `mktemp -d`): the only differing paths are the absence clause in the four prompt renders and the `polarity`/`modality` force fields of `KG_TOOL`, `buildToolSchema` and `buildOpenToolSchema`; `DEFAULT_MAX_TRIPLETS_PER_CHUNK`, `capTripletsPerChunk` and every `required` list are identical. Changes: `graph-prompt.ts` (`ABSENCE_CLAUSE` shared by both prompts, nullable enumerated `polarity`/`modality` with updated descriptions, `ForceField` type and widened `ToolSchema`, `buildOpenToolSchema` now carrying the force properties), the two updated prompt pins, the new test file, and S7. No `'not stated'` literal, no change to `POLARITIES`/`MODALITIES`, `claim-force.ts`, DB, migrations, `strict-mode.test.ts`, or `ontology-prompt-wiring.test.ts`; `odd/findings/aks-spec-conformance.md` was not created. T3 stays at `Commit: pending close-out` until the parent supplies the real SHA; this unit does not commit.

### L7 — T3 verification findings fix batch (F1, F2)

The independent T3 verification returned two findings, both fixed here with no behaviour change: F1 corrected the FALSE statement that the findings registry was absent — `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md` is tracked at that package-relative path (342 lines before this batch) — in the `graph-prompt.ts` comment near `:436-437` and in S7 of this document, and registered the absence-clause departure there as §2d (mirroring §2c: severity none against the spec, before/after prompt bytes, `ABSENCE_CLAUSE` at `packages/llmwiki-kg/ts/src/core/graph-prompt.ts:439-444` interpolated at `:448` and `:627`, nullable-in-required force fields at `:365-382` with `required` at `:384`, why, why not a spec violation, and what it costs), updating the Status line from two to three registered oracle departures (no table of contents exists in that file); F2 renamed the stale `open-extraction-contract.test.ts` title to `pins the default strict prompt byte-for-byte with the absence clause`. Two durable probe tests were added to `graph-prompt-absence.test.ts`: the literal absence clause appears exactly once in each of the four renders (strict and open, default and with `ONTOLOGY`, `split` length 2), and `parseTriplets` refuses the `'not stated'` literal for polarity and modality and drops the triplet (`[]`). No behaviour change, so no RED was applicable; the new tests pin existing behaviour. Observed: the authorized six-file vitest command = `Test Files 6 passed (6)`, `Tests 86 passed (86)`, exit 0; `corepack pnpm run typecheck:kg` = 785 files, 0 diagnostics, exit 0; `corepack pnpm run lint` = exit 1 with the same 10 pre-existing violations in the same 7 untouched files and none in the touched/created files. `graph-prompt-absence.test.ts` is 229 lines. T3 stays at `Commit: pending close-out`; this unit does not commit.
