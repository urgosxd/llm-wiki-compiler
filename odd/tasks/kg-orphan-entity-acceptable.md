# kg-orphan-entity-acceptable

This unit works on branch `fix/kg-orphan-entity-acceptable` from base commit `afe08e58`, and the file it changes is `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts`.
S1-S4 are the requirements, S5 constrains them, and the decisions and the evidence live in the Log, which is the last section of this document.

## Specs

### S1 (IN SCOPE 1 — reproduce)

1. **Reproduce it.** An orphan-entity finding whose `subject` (an entity **name**) matches 0 rows or ≥2 `ontology_entities` rows in that Stack → `accept_finding` answers `refused` with `subject_ambiguous`. **Build the case, do not assume it.** Zero rows and two-or-more rows are **two different situations** and may deserve different answers — say which of the two you are fixing and why, or fix both and distinguish them.

### S2 (IN SCOPE 2 — make a resolution reachable)

2. **Make a resolution reachable.** A human reading that finding must be able to record a decision: accept it, or reject it with what must change. **The outcome must be durable and Stack-scoped, and it must be re-derived from the same stored facts** — the same discipline the `kgf:` and `res_` paths already use: the id is recomputable by the same detectors, so acceptance is justifiable rather than a nonce.

### S3 (IN SCOPE 3 — do not guess which row)

3. **Do not guess which row the human meant.** If the name matches several rows, **the ambiguity belongs to the human, not the machine** — either the finding carries enough identity to name one, or the resolution records a decision about the *finding* rather than a row. **Whichever you choose, state the trade in the handoff and pin the case that would otherwise silently pick a row.**

### S4 (IN SCOPE 4 — honest refusal message)

4. **The refusal message must remain honest.** If it becomes resolvable, it must no longer say the decision cannot be made. **Change the message, and pin the new text** — a refusal that reads "I cannot do this" while a path exists is a lie of the kind we spent today deleting.

### S5 (Constraints)

#### OUT OF SCOPE

- **`A10`/`A8` tiers, the semantic engine, retrieval, `classifyThreats` on the file-authority path (`service.ts:552`).**
- **`deriveFindingId`.** It hashes `[rule, class, subject, message]` plus `stackId` and `occurrence` (`core/lint/finding-id.ts:70-73`). **Editing a rule's `message` or `class` orphans every stored acceptance silently.** If your fix requires changing the subject-bearing message, **stop and report instead** — that is a migration, not a fix.
- **Documentation.** Consult-only since `5948d901`. These are known false and stay untouched: `docs/openapi/ingest.openapi.json:47,:821,:908,:1348,:2066`, `docs/kg-mcp.md:267,:328`, `docs/high-threat-resolutions.md:13`, `docs/ingest-api-contract.md:1339,:1398`.
- **The stale comments** at `router.ts:99`, `compile.ts:248`, `findings-on-transaction.ts:57`, `compile-lint-after-graph.test.ts:21`, and the stale `odd/tasks/kg-first-high-producer.md:54,:67`.
- **`eslint-baseline.json`.**

#### Constraints

- **Two guard counts are live and neither may move without justification.** `ALLOWED_VERDICT_READERS` is **three** (`packages/.../wiki-hold-path-proof.test.ts` and peers). A separate `DATABASE_URL` direct-reader allow-list is **four** (`packages/api/src/graph-dsn-harness.ts` is the sanctioned harness — **reuse it, do not duplicate a literal**). The prior unit broke the second one by writing `"AKS_DATABASE_URL"` in a fixture and was right to fix it by reuse rather than widening. **Read both before adding a reader.**
- **Population accounting table is mandatory.** Base is **1110 passed files / 8007 passed tests** at `afe08e58`. **Attribute every file and every test that appears or disappears.** The last unit produced this and it is now the standard.
- **Gate of record, alone on the host**: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`, `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. **Nothing committed after the gate.**
- **If your first gate run is RED, report the red before the green.** The last two units both did and it is expected.
- **`pnpm run lint` is RED at base** in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, absent from the baseline. **Not yours: do not fix, do not baseline, name it.**
- **`vendor-contract.test.ts` will SKIP without `TYPESAFE_API_KEY`. UNVERIFIED, not passed.**
- **`Risk` line mandatory.** If a resolution that previously refused now writes a row, that is a durable-effect change: say `item 1` or `item 3` as the list dictates, and name what a human can now record that they could not before.
- **Eight workers have fabricated evidence in this session** — invented justifications, wrong line numbers, a false comment citation, a duplicated DSN literal. **Read both ends of every claim you make.**

**Push and merge are not yours.**

## Tasks

- T1 — create this feature document before the first source write (S5). route: gentle-ai-worker. commit: PENDING
- T2 — RED: the >=2-row case refuses today; capture the observed refusal and its exact message (S1). route: gentle-ai-worker. commit: PENDING
  - outcome: DONE. The `>=2` state is REACHABLE and the refusal was OBSERVED against unmodified source, not inferred. Base evidence: `packages/llmwiki-kg/ts/src/mcp/accept-finding.test.ts:519-535` (the case this unit replaces) asserted the refusal and passed 16/16 before the change. New pin: `packages/llmwiki-kg/ts/src/mcp/accept-finding-ambiguous.test.ts` failed 3/3 — `expected 'kg.orphan-entity names the entity "Jo…' to be 'kg.orphan-entity names the entity "Jo…'`, `expected 'refused' to be 'accepted'`, and `/SUBJECT_AMBIGUOUS|"subject_ambiguous"/` matched the module. The observed refusal message was `kg.orphan-entity names the entity "Jordan", which 2 rows of this Stack carry, so the decision has no single row it can name`, which proves the row count was 2 — the pair really is insertable.
  - check: `pnpm exec vitest run packages/llmwiki-kg/ts/src/mcp/accept-finding-ambiguous.test.ts` → `Tests 3 failed (3)`, exit 1.
- T3 — GREEN: accept at >=2 rows against the finding id, refuse only at 0 rows, both messages rewritten and pinned (S2, S3, S4). route: gentle-ai-worker. commit: PENDING
  - outcome: DONE, with the 0-row half CLOSED BY DELETION rather than rewritten: the 0-row refusal is unreachable by construction (L6), so `SUBJECT_AMBIGUOUS`, `ambiguousRefusal` and the `named !== 1` gate are deleted from `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts`. The acceptance now covers one occurrence: `occurrenceMessage` (`accept-finding.ts:476`) states the count and the limit, `plainAcceptanceMessage` (`:494`) keeps the `=1` wording byte-identical, and `decisionFor` (`:595`) counts rows only to choose the sentence (`:610`). No rule message, class or subject changed, so no stored acceptance is orphaned (S5).
  - covered: S1 (reproduced), S2 (accepted and durable, re-read through `lint_kg`'s acceptance filter), S3 (the sibling occurrence stays reported and unaccepted — the case that fails if anyone ever implements acceptance by name), S4 (the new text pinned literally; the dead-end token pinned out of the module).
  - replaced, not deleted: the old dead-end case at `accept-finding.test.ts:519-535` is removed and its fixture (two `Jordan` rows, two identity keys) is now the FIRST case of the new file with the opposite expectation.
  - check: `pnpm exec vitest run <both accept-finding files>` → `Test Files 2 passed (2)`, `Tests 18 passed (18)` (new file 3, existing file 15 — the 16th was the replaced case). `pnpm exec vitest related packages/llmwiki-kg/ts/src/mcp/accept-finding.ts` → `111 passed | 2 skipped (113)` files, `766 passed | 3 skipped (769)` tests. `pnpm exec tsc --noEmit` → exit 0, no output. `pnpm run lint` → exit 1, RED only in the two files named as base-red in S5 and in no file this unit touched.
  - corrected (L7), evidence: the third case no longer reads the module's source. It accepts the pair occurrence by occurrence through `accept_finding` and reads the result back through `lint_kg`: `accepted` / `acceptedCount 1` / only the sibling still reported, then `accepted` / `acceptedCount 2` / no orphan finding of that name left. `RULE_ANCHORS[KG_ORPHAN_ENTITY_RULE].why` was reworded because it claimed a row an acceptance no longer names. `pnpm exec vitest run <the three accept-finding files>` → `Test Files 3 passed (3)`, `Tests 20 passed (20)`, exit 0; `pnpm exec eslint <accept-finding.ts and accept-finding-ambiguous.test.ts>` → exit 0, no output; `pnpm exec tsc --noEmit` → exit 0, no output.
- T4 — independent verification, a verdict per S# (S1-S4). route: gentle-ai-verify. commit: PENDING
- T5 — gate of record alone on the host, plus the population accounting table against 1110 passed files / 8007 passed tests at afe08e58 (S5). route: gentle-ai-worker. commit: PENDING

## Log

### L1 — Manager assignment (verbatim)

Create `odd/tasks/kg-orphan-entity-acceptable.md` per ODD before the first source write, then close `subject_ambiguous` so an orphan-entity finding can always be accepted or refused for a reason a human can act on. Gate alone, hand off.

`main` = `afe08e58`. The blocking tier now fires: `kg.relationship-cycle` emits `HIGH` and the wiki hold path is proven end to end. **The next hole is the one that only appears once a human tries to close a finding.**

## The defect

**`subject_ambiguous`** (`llmwiki-kg/ts/src/mcp/accept-finding.ts`): constant `:114`, refused at `:467`, message `:470-471` — *"`<rule>` names the entity `<subject>`, which `<n>` rows of this Stack carry, so the decision has no single row it can name"* — gated at `:578-580` on `anchor.rowAnchored` and `named !== 1`.

**Only `kg.orphan-entity` is row-anchored** (`:207-210`). **So the refusal can fire only for that rule — and today, when it fires, a human holding a real finding has no path to acceptance.** **A finding you cannot close is a block with no exit.** **It is `MEDIUM` today, so it does not block an ingest; but the acceptance store is the mechanism every future `HIGH` depends on, and this is its first discovered dead end.**

## IN SCOPE

1. **Reproduce it.** An orphan-entity finding whose `subject` (an entity **name**) matches 0 rows or ≥2 `ontology_entities` rows in that Stack → `accept_finding` answers `refused` with `subject_ambiguous`. **Build the case, do not assume it.** Zero rows and two-or-more rows are **two different situations** and may deserve different answers — say which of the two you are fixing and why, or fix both and distinguish them.
2. **Make a resolution reachable.** A human reading that finding must be able to record a decision: accept it, or reject it with what must change. **The outcome must be durable and Stack-scoped, and it must be re-derived from the same stored facts** — the same discipline the `kgf:` and `res_` paths already use: the id is recomputable by the same detectors, so acceptance is justifiable rather than a nonce.
3. **Do not guess which row the human meant.** If the name matches several rows, **the ambiguity belongs to the human, not the machine** — either the finding carries enough identity to name one, or the resolution records a decision about the *finding* rather than a row. **Whichever you choose, state the trade in the handoff and pin the case that would otherwise silently pick a row.**
4. **The refusal message must remain honest.** If it becomes resolvable, it must no longer say the decision cannot be made. **Change the message, and pin the new text** — a refusal that reads "I cannot do this" while a path exists is a lie of the kind we spent today deleting.

## OUT OF SCOPE

- **`A10`/`A8` tiers, the semantic engine, retrieval, `classifyThreats` on the file-authority path (`service.ts:552`).**
- **`deriveFindingId`.** It hashes `[rule, class, subject, message]` plus `stackId` and `occurrence` (`core/lint/finding-id.ts:70-73`). **Editing a rule's `message` or `class` orphans every stored acceptance silently.** If your fix requires changing the subject-bearing message, **stop and report instead** — that is a migration, not a fix.
- **Documentation.** Consult-only since `5948d901`. These are known false and stay untouched: `docs/openapi/ingest.openapi.json:47,:821,:908,:1348,:2066`, `docs/kg-mcp.md:267,:328`, `docs/high-threat-resolutions.md:13`, `docs/ingest-api-contract.md:1339,:1398`.
- **The stale comments** at `router.ts:99`, `compile.ts:248`, `findings-on-transaction.ts:57`, `compile-lint-after-graph.test.ts:21`, and the stale `odd/tasks/kg-first-high-producer.md:54,:67`.
- **`eslint-baseline.json`.**

## Constraints

- **Two guard counts are live and neither may move without justification.** `ALLOWED_VERDICT_READERS` is **three** (`packages/.../wiki-hold-path-proof.test.ts` and peers). A separate `DATABASE_URL` direct-reader allow-list is **four** (`packages/api/src/graph-dsn-harness.ts` is the sanctioned harness — **reuse it, do not duplicate a literal**). The prior unit broke the second one by writing `"AKS_DATABASE_URL"` in a fixture and was right to fix it by reuse rather than widening. **Read both before adding a reader.**
- **Population accounting table is mandatory.** Base is **1110 passed files / 8007 passed tests** at `afe08e58`. **Attribute every file and every test that appears or disappears.** The last unit produced this and it is now the standard.
- **Gate of record, alone on the host**: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`, `$?` captured numerically, no `tee` in the pipe, `TESTCONTAINERS_REUSE_ENABLE` unset, `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. **Nothing committed after the gate.**
- **If your first gate run is RED, report the red before the green.** The last two units both did and it is expected.
- **`pnpm run lint` is RED at base** in `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts` — byte-identical to base, absent from the baseline. **Not yours: do not fix, do not baseline, name it.**
- **`vendor-contract.test.ts` will SKIP without `TYPESAFE_API_KEY`. UNVERIFIED, not passed.**
- **`Risk` line mandatory.** If a resolution that previously refused now writes a row, that is a durable-effect change: say `item 1` or `item 3` as the list dictates, and name what a human can now record that they could not before.
- **Eight workers have fabricated evidence in this session** — invented justifications, wrong line numbers, a false comment citation, a duplicated DSN literal. **Read both ends of every claim you make.**

**Push and merge are not yours.**

### L2 — Decision: which of the two situations this unit fixes

The >=2 situation is the reachable one and is what this unit fixes. Evidence: packages/llmwiki-kg/db/schema.sql:522-525 drops constraint unique_name_per_stack and adds unique_identity_per_stack unique (stack_id, identity_key); the identity key is lower(btrim(name)) plus an optional ctx:/id: anchor (packages/llmwiki-kg/ts/src/core/identity/key.ts:97-110), so two rows may carry one name when each carries its own disambiguator. The existing fixture at packages/llmwiki-kg/ts/src/mcp/accept-finding.test.ts:521-526 already seeds exactly that case. The 0-row situation cannot occur while the finding is in the recomputed report, because the count is exact equality on the same column the detector read in the same call (rowsNamed, packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:316-322); only a concurrent delete reaches it, so it stays refused with honest text rather than being made acceptable.

### L3 — Decision: the trade for S3 (the machine never chooses a row)

The decision is recorded against the finding id, not against a row. deriveFindingId hashes [stackId, rule, class, subject, message, occurrence] (packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:70-73); two same-named orphan rows produce two findings that differ only in their occurrence, ordered by "order by entity.name, entity.id" (packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts:52-57). Each id therefore already names one occurrence, and no rule message, class, or subject changes - so no stored acceptance is orphaned. Consequence, stated plainly: an acceptance covers one occurrence, not the name, and the sibling finding of the same name stays reported. That consequence is the case to pin.

### L4 — Decision: the two pinned texts (S4)

The refusal may no longer claim the decision cannot be made where a path exists. Accepted when the subject names >=2 rows: the response message must read, with the real values substituted, exactly: "<rule> names the entity "<subject>", which <n> rows of this Stack carry; this acceptance covers only the occurrence this finding names, not every row of that name". Refused when the subject names 0 rows: exactly: "<rule> names the entity "<subject>", which no row of this Stack carries any more, so there is nothing left to close; re-run the lint for the current findings". Both texts are pinned by a test.

### L5 — Evidence correction

Two reconnaissance passes contradicted each other about unique_name_per_stack - one concluded from the migration that dropped it that duplicate names were still impossible. That claim was false and was rejected. This document follows a third pass whose quotes were read at both ends, and the duplicate-name case is additionally proven by an existing test fixture (accept-finding.test.ts:521-526) rather than by inference from DDL alone.

### L6 — Decision: the 0-row refusal is removed, superseding L2's second half and L4's second text

L2 ended by keeping the 0-row case refused "with honest text" and L4 pinned a second sentence for it. That half is withdrawn: the branch is UNREACHABLE BY CONSTRUCTION through the public tool, so the branch, the `SUBJECT_AMBIGUOUS` constant and `ambiguousRefusal` are deleted rather than left holding a message nobody can ever read.

The proof, read at both ends:

1. The subject can only come from the report this call recomputed. `acceptFinding` (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:630-639`) calls `recomputedReport` (`:386-388`), which runs `lintKgStack(database, stackId)`; `decisionFor` looks the id up in THAT report (`:600`) and takes `finding.subject` from it. No argument of the tool supplies a subject.
2. That report's orphan findings are read from stored rows. `lintKgStack` calls `detectOrphanEntities(tx, stackId)` (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:132`), whose `readOrphanNames` selects `entity.name` from `ontology_entities where entity.stack_id = stackId` (`packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts:73-89`), and `orphanFinding` sets `subject: name` verbatim (`:117-123`) with no normalization.
3. The count is exact equality on the same table and column, with the same literal value. `rowsNamed` (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:320-327`) runs `select count(*) from ontology_entities where stack_id = $1 and name = $2` with `finding.subject`.

So `named === 0` requires a row present at step 2 to be absent at step 3. The only way is a concurrent delete between those two statements: `acceptFinding` hands `lintKgStack` the plain handle (`dependencies.database ?? db`, `:636`), not a transaction, so the two reads are two autocommit snapshots, and no tool argument and no deterministic public path produces that state. A caller of the public interface therefore cannot reach it. The residual race is answered correctly by the branch that remains: `named > 1` earns the occurrence sentence and everything else earns `plainAcceptanceMessage`, which names no row and claims nothing false about one.

The reachable case is unchanged and pinned: `>= 2` rows (`db/schema.sql:522-525` replaced `unique_name_per_stack` with `unique_identity_per_stack`) is accepted and answered with the L4 first text, and `= 1` keeps the wording it had before this unit. `accept-finding-ambiguous.test.ts` also pins the token out of the module source (`SUBJECT_AMBIGUOUS` or a `"subject_ambiguous"` literal fails the suite), so the dead end cannot quietly return.

Evidence outside this unit's surfaces that is now stale and was NOT touched (S5): `docs/kg-mcp.md:592` still lists `subject_ambiguous` in the refusal table, and `packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-escape.test.ts:21` still names it as precondition P1 in a comment. Both are reported to the parent, not edited here.

### L7 - Correction: the source-text pin is replaced by behaviour, and the orphan-entity anchor no longer claims a row

Two corrections, both inside the allowed surfaces. They change no source behaviour: the vitest run is green before and after with the same 3 files and the same 20 tests.

1. **The source-text pin is gone.** L6's last-but-one sentence said `accept-finding-ambiguous.test.ts` "also pins the token out of the module source". That case is deleted. A regex over a module's own text is a content pin and not a public-interface assertion: it certifies the spelling of a file while the behaviour it stands for rots, and it fails on a rename of a local or a reflow of a comment that changed nothing a caller can see. What replaces it is the behaviour that was actually unpinned — the pair of same-named occurrences is CLOSABLE to the last one, through `accept_finding`, one occurrence per call: accept the first, observe the sibling still reported and unaccepted, accept the sibling's own id, observe `acceptedCount 2` and no orphan finding of that name left in the report. The dead end can no longer be reintroduced silently because such a reintroduction would make that acceptance refuse, which the case observes on the tool's payload. Note what went with it: the deleted case also asserted the advertised `accept_finding` description contains no `subject_ambiguous` and does contain `unsupported_finding_rule:<rule>`. Nothing now pins that absence; `accept-finding.test.ts`'s "the surface it advertises" case pins the description's other claims. Reported to the parent rather than re-added as an unrequested case.
2. **A false `why` was reworded.** `RULE_ANCHORS[KG_ORPHAN_ENTITY_RULE].why` read "the subject names rows, so the acceptance has a row it can name", which T3 made false: the acceptance is keyed by finding id and names one OCCURRENCE of the name, never a row. It now reads "the subject names rows this Stack holds, so an acceptance names one occurrence of that name rather than the row itself". Its `anchor` ("an entity name that ontology_entities rows carry") was read and left: it is still true — the subject IS an entity name, and rows of this Stack carry it, singly or several at a time. The reword broke no test because `accept-finding-cycle-rule.test.ts`'s totality case pins `anchor` and `why` as non-empty strings, not as literals. The other seven entries were read against their detectors' own `subject:` values and no `why` or `anchor` claims anything this change falsified; all seven stand.
