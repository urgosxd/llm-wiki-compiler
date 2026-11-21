# KG finding lifecycle
Branch: feat/kg-finding-lifecycle
Status: Phase 1 accepted; Phase 2 in progress — design ruled, behaviour being written.

## Specs

**S1 — The linter never writes.** Verbatim: "**THE LINTER NEVER WRITES.** **No `--fix`, no `apply`, no mutation from the detector.**" and "**A correction path inside the linter would be a second writer outside the mutation lock and outside the audit, and this campaign rejects it by rule.**"

**S2 — A repair path is a SEPARATE MCP surface.** Verbatim: "**A repair path is a SEPARATE MCP surface.**"

**S3 — `findingId` is the only value that crosses.** Verbatim: "**`findingId` is the ONLY value that crosses between them.**" and "**Do not share a payload, do not let the detector construct an intent, do not let the writer infer the finding from its arguments.**"

**S4 — The writer refuses with a named reason.** Verbatim: "**The detector does not know what actions exist; the writer refuses with a named reason.**"

**S5 — `accept_finding` for `lint_kg`, as a separate MCP tool.** Verbatim: "**`accept_finding` for `lint_kg`, as a separate MCP tool.**"

**S6 — `repaired` and `accepted` are distinguishable.** Verbatim: "**And the honest distinction the whole loop depends on: repaired (count unchanged) vs accepted (count +1) must be distinguishable, or the report cannot tell "resolved" from "hidden".**"

**S7 — Read the existing verdict; no second store.** Verbatim: "**Read the existing verdict** so a finding on a row a human already reviewed is not re-reported as new. **No second store: the verdict that exists is the state.**" and, from Phase 1, "**The graph already stores human review. Do not invent a parallel store.**"

**S8 — The report-only pin survives.** Verbatim: "**And the report-only pin must still hold after this: a test that proves the lint tables are byte-identical before and after a lint run.** **The wiki's pin exists and was mutation-tested three ways; the KG needs the same.**"

**S9 — Risk on every commit that touches a writer.** Verbatim: "**Any graph mutation is `Risk: item 1` (data) and `item 4` (it must respect the mutation lock).** **State both on every commit that touches a writer.**"

**S10 — No full suite.** Verbatim: "**Do not run the full suite** — the gate of record is mine and serialised."

**S11 — Delivery stops at the branch.** Verbatim: "**Nothing pushed, no PR, no merge.**"

**S12 — No commit bypasses.** Verbatim: "**Never `--no-verify`, never `HUSKY=0`.**"

**S13 — Container reuse explicitly off.** Verbatim: "**`TESTCONTAINERS_REUSE_ENABLE=false` explicit; report whether the harness printed `started`/`schema replayed`.** **The default is reuse and unset silently adopts a ten-hour-old shared container.**"

**S14 — No secrets touched.** Verbatim: "**Never read, print or commit `.env`, `~/.docker/config.json` or key material.**"

**S15 — Evidence: a fresh `path:line` per premise.** Verbatim: "**Every premise needs a fresh `path:line` you quoted.** **An absence claim needs the command whose output was empty.** **Six false absence claims were corrected in durable documents today; this is the pattern to interrupt.**"

**S16 — A line number is a claim.** Verbatim: "**A line number is a claim.** **Adding lines above it falsifies it and no test catches that — two branches falsified thirty-one citations between them today by inserting lines above them.** **If your edit moves lines other files cite, keep it net-zero or re-read every citation.**"

**S17 — Name the gate LIST, never the number.** Verbatim: "**When you state a gate count, name the LIST, never the number.** **`AGENTS.md`'s pre-commit checklist and `STATIC_GATES` are different sets of six; the checklist omits `typecheck:kg`.**"

**S18 — Six `STATIC_GATES`, each reported separately.** Verbatim: "**Six `STATIC_GATES`, each reported separately.** **A `fallow:ci` that prints "compared nothing" is not a green.** **And `fallow`'s `introduced: 1` can mean "crossed a detection threshold in this changeset", not "created by this changeset" — if it fires, measure which before fixing anything.**"

**S19 — Phase 1 measures what is already there.** Verbatim: "**Phase 1 — measure the state that is already there, before designing anything**" and "**The graph already stores human review. Do not invent a parallel store.**" The six measurements, verbatim:

1. "**What does `verified` mean on `ontology_relationships` and on `ontology_entities`?** **Quote the column and its CHECK, and the verification columns around `db/schema.sql:488-489` / `:516-517`.** **What are the possible values, and what does each mean in the code that writes it?**"
2. "**Who writes it, and through what path?** **Quote the writers.** **If a human verdict can only be set by the ingester, say so — that changes the design.**"
3. "**Can a finding be mapped to the row that carries the verdict?** **A finding names a rule and a subject; the verdict lives on a row.** **If the mapping is not deterministic, say which findings cannot be mapped and why.**"
4. "**Is `confidence` a reviewed state or a model output?** **Quote where it is written.**"
5. "**Does the wiki's `accept_finding` have a stored record?** **Quote its table and columns — a sibling shape to pin against, or a reason it cannot be reused across the package boundary.**"
6. "**Where must a cross-dimension report live?** **`wiki ↔ kg` is forbidden BOTH ways and `{wiki,kg} → api` is forbidden, so a single report over both dimensions cannot live in either package.** **Confirm the topology and say where it belongs — do not assume my answer.**"

**S20 — Phase 1 ends in a report and a stop; the design ruling precedes behaviour.** Verbatim: "**Report Phase 1 and STOP.**" and "**I will rule on the design before you write behaviour.**"

**S21 — This document is written first.** Verbatim: "**This is a large task: write `odd/tasks/kg-finding-lifecycle.md` first** — header, `## Specs` with numbered `S#` quoting every exact string emitted, `## Tasks` one line per task with linked `S#`, `## Deferred` naming each rejected mechanism with its reason, `## Log` with `L1` as this task verbatim."

### Phase 1 questions, ruled

**S22 (REFUTED in the Phase 1 ruling) — Where the cross-dimension report lives.** Reserved by L1: "**Where must a cross-dimension report live?**" and "**Confirm the topology and say where it belongs — do not assume my answer.**" **REFUTED (Phase 1, measured):** the premise "`{wiki,kg} → api` is forbidden, so a single report over both dimensions cannot live in either package" only half holds. `wiki → api` and `kg → api` are indeed forbidden (`eslint.config.mjs:189-194`, `:223-229`), but `api` itself is explicitly unrestricted (`:304-312`, with `:311 rules: { "no-restricted-imports": "off" }`), and `packages/api` is already the sanctioned joiner that imports both dimensions. The measured constraint is therefore not "a cross-dimension report cannot live anywhere"; it is "that report lives in `packages/api`".

**S23 (REFUTED in the Phase 1 ruling) — How findings map to rows that carry the verdict.** Reserved by L1: "**Can a finding be mapped to the row that carries the verdict?**" and "**If the mapping is not deterministic, say which findings cannot be mapped and why.**" **REFUTED (Phase 1, measured):** no rule maps a finding to a verdict row, because `subject` is a display value, not an identity. Per rule, in one compressed line each: `kg.orphan-entity` — subject is the entity `name` (`core/lint/orphan-entity.ts:123`), and `unique (stack_id, identity_key)` is the only uniqueness left (`db/schema.sql:524-525`) because `unique_name_per_stack` was dropped (`:522`); `kg.relationship-domain-range` — subject is the relationship `type` (`core/lint/relationship-consistency.ts:164`), so many rows; `kg.type-undeclared` — subject is a type set (`type-consistency.ts:185`); `kg.type-unused` — zero rows, anchored to `stacks.ontology` (`type-consistency.ts:203`); `kg.ontology-acyclicity-undeclared` — subject is `"ontology:acyclicity"`, zero rows (`:219`); `kg.missing-relation` — zero relationships by construction (`missing-relation.ts:260`, skipped at `:313`), anchored to a document chunk.

### The ruled unit: `accept_finding` with no store (S24-S31)

**S24 — `findingId` is introduced by this unit, and its definition and its stability rule are both part of the deliverable.** `findingId` does not exist in the repository today; this unit introduces it. Definition, recorded verbatim: `findingId` is `kgf:` followed by the first 16 lowercase hex characters of `sha256` over a canonical JSON array of `[stackId, rule, class, subject, message, occurrence]`, where `occurrence` is the 0-based index of the finding among findings with an identical `(rule, class, subject, message)` tuple in the report's own stable order.

**Stability rule, stated exactly.** The id is stable across runs over unchanged data, because the detector is read-only and ordered; when the underlying data changes between a lint run and an accept call, the id may name no finding, and the writer answers `finding_not_found` — a stale id can never select a different finding's content, because the id is derived from that content; two content-identical findings are distinguishable only by `occurrence`, and a content-identical finding at the same ordinal is by definition indistinguishable. Because this unit stores nothing, a stale id can only produce a refusal.

**S25 — The refusal vocabulary, each an exact token.** `finding_not_found` (no finding in the current report carries that id — the data moved or the finding is gone); `unsupported_finding_rule:<rule>` (the finding matched a rule whose subject is not a row identity, so it can never be accepted without a store — five of the six rules); `subject_ambiguous` (the rule anchors to rows but the subject resolves to zero rows or more than one — today this is `kg.orphan-entity`); `acceptance_unavailable` (the rule anchors to exactly one row but this unit has no store to record the acceptance).

**S26 — `repaired` vs `accepted`, in the report's own units.** The tool answers with `outcome`, `findingCount` and `acceptedCount`. In this unit `outcome` is always `"refused"` and `acceptedCount` is always `0`, so nothing hidden is ever counted as resolved and nothing repaired is ever counted as hidden. The contract a later store must satisfy: `accepted` increments `acceptedCount` by 1 while `findingCount` stays; `repaired` leaves both counts unchanged and the finding is absent from the next run.

**S27 — How a refusal is represented.** The refusal of a well-formed request is a JSON text result with `isError` unset — the established idiom for a domain outcome (`packages/wiki/src/utils/types.ts:467-471` `publicationRefusal`, `packages/foundation/src/health-report.ts:327-331` `state`+`reason`), NOT `errorResult`, whose `text` is prose only (`packages/llmwiki-kg/ts/src/mcp/handlers.ts:45-46`). Argument errors (absent or malformed `stackId`, absent `findingId`) stay `errorResult`, following `mcp/lint-kg.ts:63-68`. No test in the repository pins "a success payload must not set `isError`" — this unit adds the first.

**S28 — No store, no write.** This unit adds no table, no migration, no column and no write statement; the successor is the named follow-up `lint_findings`. `Risk: none` for this unit **because it writes nothing**; `Risk: item 1` (data) and `Risk: item 4` (mutation lock) do not arise here and are the successor's.

**S29 — The tool surface.** Tool name `accept_finding`, input schema exactly `{stackId, findingId}` — no other property, and never a finding object. Registration touches `mcp/tools.ts` `MCP_TOOLS`, `mcp/dispatch.ts`, a new handler, `mcp-tools.test.ts` (the name array and both `5`s), and `test/mcp/union-inventory.ts` (18 → 19). Its description must NOT reuse `"No LLM call, and nothing is written."` — that is exactly the claim this tool breaks; it needs its own sentence.

**S30 — The pin.** Extend the existing `packages/llmwiki-kg/ts/src/core/lint/lint-report-only.test.ts`; do not rebuild it. Prove the new writer family cannot write: fingerprint the same `LINT_READS_TABLES` rows before and after calling `accept_finding` with (i) a valid id, (ii) an unsupported-rule id, (iii) a missing id.

**S31 — Commands run on the documented toolchain.** `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"` because `engines.node` is `^24` and the session default is v22.23.2; and `TESTCONTAINERS_REUSE_ENABLE=false` explicit on any focused run, reporting whether the harness printed `started`/`schema replayed`.

## Tasks

- [x] T1 — Phase 1 measurement (six answers + premise corrections) (S15, S16, S19, S20) (route: read-only explore) (commit: `427c60dc`)
- [x] T2 — revise this document to the ruling (S22, S23, S24-S31) (route: parent inline) (commit: `427c60dc`)
- [x] T3 — introduce `findingId`: `core/lint/finding-id.ts`, `id` on `KgFinding` (`core/lint/findings.ts`), stamped in `core/lint/lint-stack.ts`; test-first (S24) (route: `gentle-ai-worker`) (commit: `99e441e5`)
- [x] T4 — `accept_finding` MCP tool: handler, registry, dispatch, refusal vocabulary, counts; test-first (S25, S26, S27, S29) (route: pending parent routing) (commit: `5d8859f8`)
- [x] T5 — extend the report-only pin to the writer family (S30) (route: pending parent routing) (commit: `5d8859f8`)
- [x] T6 — gates: focused tests + `pnpm run gates:static`, each reported separately (S18, S31) (route: parent — the gate of record is parent-serialised per S10) (commit: the `docs(kg)` commit that carries L5 — a hash cannot contain itself)

## Deferred

**(a) A `--fix` / `apply` inside the linter.** Rejected by L1: "**THE LINTER NEVER WRITES.** **No `--fix`, no `apply`, no mutation from the detector.**" Reason quoted: "**A correction path inside the linter would be a second writer outside the mutation lock and outside the audit, and this campaign rejects it by rule.**"

**(b) A parallel verdict store alongside the existing one.** Rejected by L1: "**No second store: the verdict that exists is the state.**" and "**The graph already stores human review. Do not invent a parallel store.**"

**(c) A shared payload between detector and writer, the detector constructing an intent, or the writer inferring the finding from its arguments.** Rejected by L1: "**Do not share a payload, do not let the detector construct an intent, do not let the writer infer the finding from its arguments.**" Reason quoted: "**The detector does not know what actions exist; the writer refuses with a named reason.**" and "**`findingId` is the ONLY value that crosses between them.**"

**(d) Reusing `verified` as the acceptance store.** Refused in the Phase 2 ruling because one flag has two live side effects that the action never names: `routes/aks/export.ts:180` changes `?verified_only=true` export membership, and `routes/reclassify/select.ts:346` pushes the row into `refused` forever, surfacing as `refused_verified` and a `refused:verified_row_preserved` log — so "accept this finding" would silently also mean "this row is never reclassified again". It is refused for a second, independent reason: resolving a display-string `subject` to one row (S23) refuses `subject_ambiguous` more often than it succeeds.

## Follow-ups

- `lint_findings` acceptance store keyed on a stable `findingId` — schema migration, `Risk: item 1`; **the next unit must DEFINE the advisory lock rather than assume one: there is no advisory lock on the KG graph write path today** (only `routes/reclassify/persist.ts:200` refusal-log dedup and `routes/classification-log/prune.ts:244`).
- Declaration repair (`stacks.ontology` via `PATCH /stacks/:id`, `routes/stacks.ts:99`, `:569-573`) — a different action from `accept`, `Risk: item 3`, its own unit.
- `KG_TO_WIKI` does not match the bare `@repo/wiki` specifier: "a rule that cannot match the specifier anyone would write is a rule that will one day not match." No live site today.
- The wiki has no `accept_finding` and no `override_page` in source — `git log -S'accept_finding' --all` is empty on every ref, and `override_page` is a deferred plan (`odd/tasks/page-override-layer.md:5`, `:158`). There is no sibling shape to pin against.
- `oracle/aks-specification-v0.1.0/SCHEMA.json:254` says `verified` "Drives scope graduation"; no code reads `verified` to admit or graduate anything (`grep -rni graduat` → comments only). Documented meaning and actual behaviour disagree.
- The api-side shape pin `packages/api/src/kg-lint-shape-compatibility.test.ts:142` types its literal as `KgFinding` and pins six field names while the live `lint_kg` payload now carries a seventh (`id`, from `KgIdentifiedFinding`) — the declared shape and the served payload disagree, so decide whether that pin tracks the payload.
- The `lint` ratchet's emitted failure message advises "refresh with pnpm run lint:update", but `--update` is reduction-only unless the configuration digest moved (`scripts/lint-ratchet.ts:32-35`), so following the message cannot record a legitimate new allowance — the advice and the doctrine disagree, and this unit hit it with a real violation. (AGENTS.md already names the gap; this records a measured instance.)

## Log

### L1

````text
Project assignment for branch feat/kg-finding-lifecycle:

# The KG lint can detect and cannot act — give it a lifecycle, without letting the linter write

## The gap being closed, measured
**`lint_kg` reports findings and has no way to accept, suppress or repair one.** **So it repeats the same valid findings forever, and the new ones drown among the old — which makes the report unusable after the first run.**

**The wiki solved this and the KG did not.** **The wiki has `accept_finding` (a first-class repair: without it the report repeats forever) and `override_page` (a surgical page override that survives recompile).** **The KG has neither.**

## The one rule that must not bend
**THE LINTER NEVER WRITES.** **No `--fix`, no `apply`, no mutation from the detector.** **A correction path inside the linter would be a second writer outside the mutation lock and outside the audit, and this campaign rejects it by rule.**

**A repair path is a SEPARATE MCP surface.** **The detector does not know what actions exist; the writer refuses with a named reason.** **`findingId` is the ONLY value that crosses between them.** **Do not share a payload, do not let the detector construct an intent, do not let the writer infer the finding from its arguments.**

**And the report-only pin must still hold after this: a test that proves the lint tables are byte-identical before and after a lint run.** **The wiki's pin exists and was mutation-tested three ways; the KG needs the same.**

## Phase 1 — measure the state that is already there, before designing anything
**The graph already stores human review. Do not invent a parallel store.**

1. **What does `verified` mean on `ontology_relationships` and on `ontology_entities`?** **Quote the column and its CHECK, and the verification columns around `db/schema.sql:488-489` / `:516-517`.** **What are the possible values, and what does each mean in the code that writes it?**
2. **Who writes it, and through what path?** **Quote the writers.** **If a human verdict can only be set by the ingester, say so — that changes the design.**
3. **Can a finding be mapped to the row that carries the verdict?** **A finding names a rule and a subject; the verdict lives on a row.** **If the mapping is not deterministic, say which findings cannot be mapped and why.**
4. **Is `confidence` a reviewed state or a model output?** **Quote where it is written.**
5. **Does the wiki's `accept_finding` have a stored record?** **Quote its table and columns — a sibling shape to pin against, or a reason it cannot be reused across the package boundary.**
6. **Where must a cross-dimension report live?** **`wiki ↔ kg` is forbidden BOTH ways and `{wiki,kg} → api` is forbidden, so a single report over both dimensions cannot live in either package.** **Confirm the topology and say where it belongs — do not assume my answer.**

**Report Phase 1 and STOP.** **I will rule on the design before you write behaviour.**

## What the unit will build, so Phase 1 aims at it
1. **`accept_finding` for `lint_kg`, as a separate MCP tool.** **And the honest distinction the whole loop depends on: repaired (count unchanged) vs accepted (count +1) must be distinguishable, or the report cannot tell "resolved" from "hidden".**
2. **Read the existing verdict** so a finding on a row a human already reviewed is not re-reported as new. **No second store: the verdict that exists is the state.**
3. **The two-surface separation:** detector and writer share only `findingId`; the writer refuses with a named reason; the detector is provably unable to write.

**Any graph mutation is `Risk: item 1` (data) and `item 4` (it must respect the mutation lock).** **State both on every commit that touches a writer.**

## Rules
- **Every premise needs a fresh `path:line` you quoted.** **An absence claim needs the command whose output was empty.** **Six false absence claims were corrected in durable documents today; this is the pattern to interrupt.**
- **A line number is a claim.** **Adding lines above it falsifies it and no test catches that — two branches falsified thirty-one citations between them today by inserting lines above them.** **If your edit moves lines other files cite, keep it net-zero or re-read every citation.**
- **When you state a gate count, name the LIST, never the number.** **`AGENTS.md`'s pre-commit checklist and `STATIC_GATES` are different sets of six; the checklist omits `typecheck:kg`.**
- **Six `STATIC_GATES`, each reported separately.** **A `fallow:ci` that prints "compared nothing" is not a green.** **And `fallow`'s `introduced: 1` can mean "crossed a detection threshold in this changeset", not "created by this changeset" — if it fires, measure which before fixing anything.**
- **`TESTCONTAINERS_REUSE_ENABLE=false` explicit; report whether the harness printed `started`/`schema replayed`.** **The default is reuse and unset silently adopts a ten-hour-old shared container.**
- **Do not run the full suite** — the gate of record is mine and serialised.
- **Never `--no-verify`, never `HUSKY=0`.** **Never read, print or commit `.env`, `~/.docker/config.json` or key material.**
- **Nothing pushed, no PR, no merge.**
- **This is a large task: write `odd/tasks/kg-finding-lifecycle.md` first** — header, `## Specs` with numbered `S#` quoting every exact string emitted, `## Tasks` one line per task with linked `S#`, `## Deferred` naming each rejected mechanism with its reason, `## Log` with `L1` as this task verbatim.

## Report
**The six Phase 1 answers, then every place this brief is wrong.** **A sibling unit corrected six of my premises in one turn today; that was the most useful thing it did.**
````

### L2

Manager ruling on the two open design questions (verbatim):

````text
## R1 — (c) only. Not (a), and (b) waits.
**`accept_finding` exists, validates the id, and refuses with a named reason for every rule that has no unique row anchor. No store, no lie.** **That is the unit.**

**Why (a) is refused, and it is the same reason for R2: `verified` is not a neutral flag.** **Flipping it false→true changes `?verified_only=true` export membership **and** makes `routes/reclassify/select.ts:346` push the row into `refused` forever, surfacing as `refused_verified` and a `refused:verified_row_preserved` log.** **So "accept this finding" would silently mean "this row is never reclassified again" — an action whose name says one thing and whose effect is another, chosen for the caller.** **That is the failure mode this campaign rejects by name, and covering 1 of 6 rules does not buy enough to justify it.**

**And (a) cannot work for the general case anyway, because your answer 3 is decisive: `subject` is a display value, never an identity, and `unique_name_per_stack` was **dropped**.** **A writer resolving a display string to one row refuses `subject_ambiguous` more often than it succeeds — so (a)'s escape hatch is its normal path.**

**(b) is real and is a different action: mutating `stacks.ontology` is repairing the **declaration**, not accepting a **finding**, and it leaves no record that anyone saw the finding.** **Own unit, own `Risk: item 3`, and it does not belong behind the word `accept`.**

## R2 — No. `verified` is not the acceptance store, and the reason is measured
**See above: one flag, two live side effects, neither named by the action.** **Answer the question with that, and record that the claim in `oracle/…/SCHEMA.json:254` about `verified` driving "scope graduation" has **no code behind it** — so the column's documented meaning and its actual behaviour already disagree.** **That is the fifth served claim today with no mechanism under it.**

## `findingId` — you introduce it, and you state its stability rule
**It does not exist; your measurement is right.** **So the unit must define it, and the definition is the deliverable as much as the tool.** **State explicitly: what it is computed from, and what happens when the underlying data changes between a lint run and an accept call.** **A `finding_not_found` refusal is the honest answer, and it must be tested — an id that silently resolves to the wrong finding is worse than no id.**

## What (c) must prove
1. **The full rule surface** — all six rules reach the writer, and five get a named refusal naming the rule.
2. **Two surfaces, no shared payload** — the writer recollects or recomputes, never receives a finding object; only the id crosses.
3. **The report-only pin already exists** (`lint-report-only.test.ts`: `LINT_READS_TABLES`, full-row `toEqual`, anti-inertness) — **do not rebuild it; extend it to prove the new **writer family** cannot write during a lint run.** **And my claim that the wiki's pin was "mutation-tested three ways" is **unverified and mine** — do not repeat it; if you want it, mutation-test the KG's own pin and say so.**
4. **`repaired` vs `accepted` must be distinguishable in the output even when acceptance is refused for most rules** — because that distinction is the contract a later store has to satisfy.

## Named follow-up, not built here
**A `lint_findings` acceptance store keyed on a stable id** — schema migration, `Risk: item 1`, its own unit, and the design question (what an id is stable *against*) is the whole of it.** **Until then the honest state is: the surface exists, most rules refuse, and the refusal is a name rather than a silent no-op.**

## Preconditions and two more things to record
- **Install first: `corepack pnpm install --frozen-lockfile`.** **Without `node_modules` no gate could run, and you reported them unrun rather than green — correct.**
- **No advisory lock exists on the KG graph write path.** **Since (c) writes nothing, `item 4` does not arise here; but say it in the document, because the next unit will hit it and it must define the lock rather than assume one.**
- **The `KG_TO_WIKI` regex not matching bare `@repo/wiki`** is a latent boundary hole with no live site. **Name it in `## Follow-ups` with that phrasing — a rule that cannot match the specifier anyone would write is a rule that will one day not match.**
````

### L3

Two cleanups applied to the delivered unit, then the work committed in reviewable slices.

**Cleanup 1 — one `connect` helper instead of two copies.** `accept-finding.test.ts` carried a
copy of the in-memory `connect()` helper from `lint-kg.test.ts`. It is now one exported helper,
`connectMcpClient(dependencies, clientName)` in `packages/llmwiki-kg/ts/src/mcp-harness.ts`, and
both suites import it. No assertion changed and no test was renamed. Both suites pass after the
dedup: `lint-kg.test.ts` 3/3, `accept-finding.test.ts` 6/6.

**Cleanup 2 — the inventory prose.** `docs/kg-mcp.md` declared **18 names** and called `lint_kg`
the "fifth graph tool"; the served surface is 19 names and six KG tools. The page now says
nineteen, names `accept_finding` as the sixth graph tool — served from the Stack's stored rows
rather than from `baseUrl` — and states that it refuses every well-formed request today instead
of claiming it accepts anything. `packages/api/src/host/mcp-union.ts` said "the 18-name surface"
in a comment; it now says nineteen, comment-only and net-zero in line count so the page's
citations into that file stay valid.

**The commits** (all on `feat/kg-finding-lifecycle`; nothing pushed, no PR, no tag, no amend):

- `427c60dc` — `docs(odd): rule the KG finding lifecycle onto a store-less accept_finding`
- `99e441e5` — `feat(kg): derive a stable findingId for every lint finding`
- `5d8859f8` — `feat(kg): add accept_finding that refuses by name and writes nothing`
- `07a2f984` — `docs(kg): move the MCP inventory prose to nineteen names`
- this commit — `docs(odd): record the delivered slices and their commits`

**One transient failure, unproven and unnamed.** During the delivered unit the union/inventory
suite failed once, and the implementer could not reproduce it in three subsequent runs. The
failing test's name was never captured, so it is recorded as unproven and unnamed rather than as
a known failure: nothing about it is established. The same suites passed in this turn.

**Gates observed in this turn.** Both MCP suites 9/9 after the dedup; the five inventory pins
(`test/mcp/no-graph-inventory.test.ts`, `test/mcp/mcp-auth-policy.test.ts`,
`test/mcp/one-image-both-mcp-surfaces.test.ts`, `test/mcp/stdio-self-served-kg.test.ts`, and the
`test/mcp/union-inventory.ts` module they share) plus the report-only pin 18/18, with
`TESTCONTAINERS_REUSE_ENABLE=false` explicit and the harness printing `started` and
`schema replayed`; `typecheck:kg` reported 0 diagnostics across 453 files. Every commit's hook
ran `fallow:ci` and then `tsc --noEmit`. `fallow:ci` compared nothing on `427c60dc` — its base
ref, local `main`, already contained that HEAD — and compared the changeset on the three later
commits, printing `0 dead-code, 0 complexity, 0 duplication introduced since main (verdict
pass)`. `T6`, the parent's serialised gate run, remains open.

### L4

Independent verification of the delivered unit, and the gate-conformance round that followed it.

**The verdict, plainly.** Gate **RED** on two of the six gates — `lint` reported three
`max-lines-per-function` violations (limit 39) and `fallow:kg` reported `dead_code_introduced: 7`
and `duplication_introduced: 2` (verdict `fail`) — while **all six invariants PASSED** and the
writer surface was found sound: `accept_finding` receives an id and nothing else, recomputes the
report itself, writes nothing, and refuses by name. Nothing about the design was in question; the
round was conformance only, and no behaviour changed.

**The five defects, and their fix.**

1. **Three `max-lines-per-function` violations.** `accept-finding.ts:281` `acceptFinding` was 71
   lines; `finding-id.test.ts:75` and `accept-finding.test.ts:151` were two oversized `describe`
   bodies (85 and 43 lines). `acceptFinding` is now three named steps — `checkedAcceptance`,
   `recomputedReport`, `findingRefusal` — each under 40 lines, and the two `describe` blocks were
   split along the claims they already made. No assertion was weakened and no test was removed;
   the emitted payload is byte-identical (keys, order and the four reason tokens unchanged).
2. **Seven dead exports in the KG package.** `finding-id.ts:55 FINDING_ID_PREFIX`,
   `accept-finding.ts:81/84/87 FINDING_NOT_FOUND|SUBJECT_AMBIGUOUS|ACCEPTANCE_UNAVAILABLE`,
   `:101 unsupportedFindingRule`, `:142 RULE_ANCHORS` and `:199 FindingRefusal` are now
   module-local. No test imported any of them, so the names stay as named constants (the reason
   tokens were never inlined) and only the `export` keyword went.
3. **One clone group duplicating the `stackId` prologue** (`accept-finding.ts:282-292` against
   `lint-kg.ts:60-70`). Both now call ONE shared guard, `checkedStackId` in `mcp/handlers.ts`, and
   the refusal wording is unchanged: `lint-kg.test.ts` still asserts
   `Error: 'stackId' must be provided.` and the `stackIdProblem` sentence, `accept-finding.test.ts`
   still asserts its own two `findingId` refusals.
4. **One clone group inside the test file** — the six-rule seeding prologue at
   `accept-finding.test.ts:204-208` and `:295-299`. It is one helper now, `withSeededReport`, which
   differs between the two cases only by the fixture name it is given.
5. **Five stale `docs/kg-mcp.md` citations and two stale test titles.** Lines this branch inserted
   above them had displaced the numbers; each target was re-read and corrected rather than
   re-guessed — `lint-stack.ts:72` → `:82` for `lintKgStack`, `lint-stack.ts:87-97` → `:102-112` for
   the nine axis records, `dispatch.ts:49-52` → `:50-53` (the old range stopped short of
   `return lintKg`), and `kg-app.test.ts:72/129/145` → `:81/138/154`. The two `18-name` test titles
   (`test/mcp/stdio-self-served-kg.test.ts`, `test/mcp/mcp-auth-policy.test.ts:28`) now say
   nineteen, which is what both already assert; no assertion changed.

**A confirmed slice wart, recorded and not rewritten.** `99e441e5` has `lint-kg.test.ts` importing
`connectMcpClient` from `mcp-harness.ts`, and that helper only lands in `5d8859f8` — so that
commit does not build alone. Confirmed, recorded here, and deliberately NOT rewritten: the history
is not being rebased, and the branch tip is what the gate of record measures.

**A pre-existing flake, and not this branch's.** `one-image-both-mcp-surfaces.test.ts` —
`keeps a wiki tool answering after a KG tool fails` — reproduces at baseline `7a4ca774` (the commit
before this branch's first slice) in 3 of 7 concurrent runs, and passes 4 of 4 serial runs. It is
concurrent-suite pressure that predates this branch, not a regression introduced by it.

**S7 is deliberately unimplemented, by ruling.** L2 R2 refused `verified` as the acceptance store,
so "read the existing verdict" has no compliant implementation in this unit. Its successor is named
in `## Follow-ups`: the `lint_findings` store, `Risk: item 1`, its own unit.

### L5

The citations the last fix round's own insertion moved, and a pin so the class stops recurring.

**The six `STATIC_GATES` at `c46bf090`, named rather than counted (S17), each reported
separately (S18):** `tsc`, `typecheck:tests`, `typecheck:kg`, `lint`, `fallow:ci`, `fallow:kg` —
all six green. `fallow:ci` genuinely compared the changeset rather than passing vacuously: its
comparison base is local `main` = `7a4ca774`, `merge-base(refs/heads/main, HEAD)` on this branch
is that same `7a4ca774` and is not HEAD, and `scripts/fallow-ci.sh`'s `refuse_vacuous_base`
printed no WARNING — so the audit attributed findings against a real base and answered `0
dead-code, 0 complexity, 0 duplication introduced since main (verdict pass; 0 dead-code, 0
complexity, 0 duplication inherited, not counted)`. `fallow:kg` answered `"verdict": "pass"` with
`dead_code_introduced: 0`, `complexity_introduced: 0`, `duplication_introduced: 0`
(`duplication_inherited: 5`, not counted). `lint`: `ESLint ratchet: 1957 files scanned; 556
baseline violations in 394 files across 421 rule/file entries; no regression.`
`typecheck:tests`: `Test type-check: 1872 files checked; 237 baseline diagnostics in 85 files; no
regression.` `tsc` and `typecheck:kg` were the two this round did not re-run; their green is the
verification round's.

**Every `handlers.ts` citation re-read against the file, and every one of them was wrong.**
`d49f6ca8` inserted ~36 lines into `packages/llmwiki-kg/ts/src/mcp/handlers.ts`, where the page
cites that file in nine paragraphs, and some numbers were already stale at baseline `7a4ca774` —
a number that was wrong before the insertion is wrong, not preserved. **Fourteen citation sites
were corrected (thirteen distinct claims; `:369` is cited twice)**, and not one was adjusted to
fit a sentence: where the sentence had stopped describing the file it was rewritten instead.

| Cited as (`handlers.ts`) | Corrected to | The line read |
| --- | --- | --- |
| `:369` | `:622` | `const response = await deps.fetchImpl(…baseUrl}/stacks…, {` — the `list_stacks` proxy |
| `:399-401` | `:481-485` | `payload["accepted_only"] = args["accepted_only"];` … `…/aks/v1/context…` |
| `:478-480` | `:553-557` | `params["accepted_only"] = booleanParam(args, "accepted_only");` … `"/aks/v1/traverse"` |
| `:517-519` | `:585-589` | the same `params["accepted_only"]` line … `"/aks/v1/entities"` |
| `:68` | `:69` | `const ACCEPTED_ONLY_TYPE_ERROR = "Error: 'accepted_only' must be a boolean.";` |
| `:76-79` | `:77-80` | `function acceptedOnlyRefusal(args: Record<string, unknown>): string \| undefined {` |
| `:391` | `:472` | `const checked = checkedStackArgs(args);` in `queryStack` |
| `:462` | `:536` | the same line in `traverseStack` |
| `:501` | `:568` | the same line in `getEntities` |
| `:420-440` | `:391-407` + `:422-439` | `async function refuseEdgeIndex(` … `function refusedEdgeKeys(body, labels): RefusedEdges` |
| `:165-169` | `:302-306` + `:287-300` | `interface ResolvedDependencies { baseUrl; apiKey; fetchImpl }`, and `McpDependencies`' optional `readonly database?: Database` — **sentence rewritten**: "no pool, no database handle" is true of the resolved surface the four HTTP tools receive, not of the injectable one, and `:165-169` is `stackSelection`, which declares no dependency at all |
| `:324` | `:589` | `return graphRead(deps, "/aks/v1/entities", …)` |
| `:279` | `:557` | `return graphRead(deps, "/aks/v1/traverse", …)` |
| `:369` | `:622` | the `list_stacks` proxy, second site |

**The same insertion displaced nine more citations into two other files, and they were corrected
too (six distinct claims)** — they are the same defect on the same page, and leaving them would
have meant publishing a page known wrong: `lint-kg.ts:70-72` → `:64-65` (`return
textResult(JSON.stringify(lint));`), `lint-kg.ts:70-71` → `:63-64` (`dependencies.database ?? db`
then the aggregate call), `lint-kg.ts:59-73` → `:55-66` (the whole `lintKg`; the file is 66 lines,
so the old range ran past EOF), `accept-finding.ts:296-300` (three sites) → `:315-318`
(`async function recomputedReport(`) and `:436-437` (`const database: Database =
dependencies.database ?? db;`), `accept-finding.ts:199-214` (two sites) → `:194-209` (`interface
FindingRefusal` with `readonly outcome: "refused"` and `readonly acceptedCount: number`), and the
four reason tokens `:81`, `:84`, `:87`, `:90` → `:76-85` (`FINDING_NOT_FOUND`, `SUBJECT_AMBIGUOUS`,
`ACCEPTANCE_UNAVAILABLE`, `UNSUPPORTED_RULE_PREFIX`).

**And the pin, so that a number cannot rot unobserved again.**
`packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` is a table of twenty-nine claims plus an id
test, thirty tests in all — the `lintKgStack` entry point, the finding shape and the stamped `id`,
both dispatch arms, the `accept_finding` schema range, three `kg-app.test.ts` test names, and the
`accepted_only` forwarding, the
`ACCEPTED_ONLY_TYPE_ERROR` constant, the refusal, the `checkedStackArgs` call site, the refused-edge
resolvers, the `list_stacks` proxy and both dependency interfaces in `handlers.ts`. It no longer
lives under `test/docs/` because `test/**` is `WIKI_SIDE` (`eslint.config.mjs:90`), so importing
`@repo/kg` from it is a boundary reach and a reachable pin would have had to be frozen as debt.
Each row names a file and the range the page spells, and the test asserts that the page still spells it AND that
those lines still carry the tokens the claim depends on — so a line inserted above a cited one
fails the token assertion even when the page and the table agree. Both were observed red before the
green: a page citation broken to the stale `:399-401` failed with `the page no longer spells …`,
and a range drifted to `:479-483` (page and table together, the exact S16 shape) failed with
`no longer carries "/aks/v1/context"`. It is a citation guard, not a spelling test, and it needs
no database.

**Two things the last verification could NOT prove, stated plainly.** First, **the flake rate**:
`one-image-both-mcp-surfaces.test.ts` → `keeps a wiki tool answering after a KG tool fails`
reproduced 3 of 7 concurrent runs at baseline and 0 of 4 serial runs, so "it is concurrent-suite
pressure" is the shape of the evidence and not a rate — it was not reproduced serially, and nothing
here measures how often it fires under the gate of record. Second, **"nothing pushed"**: the
remote-side absence is unproven offline, and all this branch has is local evidence —
`git for-each-ref refs/remotes/origin/feat/kg-finding-lifecycle` returns nothing,
`git for-each-ref refs/remotes | grep -c kg-finding` is `0`, and `git rev-parse --abbrev-ref
--symbolic-full-name @{u}` answers `fatal: no upstream configured for branch
'feat/kg-finding-lifecycle'`. A local branch with no upstream and no remote-tracking ref is
consistent with never having been pushed; it is not a remote read.

### L6

The gate of record, run twice, what the second run settled, and the two things it did not.

**Run 1 of the gate of record, at `163a0d52`: NOT GREEN.** Exit `1`. Turbo reported `Tasks: 0
successful, 1 total` and `Failed: //#test`; vitest reported `Test Files 1 failed | 1022 passed | 5
skipped (1028)`, `Tests 1 failed | 7391 passed | 12 skipped (7404)`, `Duration 1465.88s` (24m27s
serial). The failure was deterministic, not the flake: `test/package-selection-union.test.ts >
freezes the orphan ratchet so a new unreachable test cannot slip in silently` — `expected [ …(36) ]
to deeply equal [ …(35) ]`, because the new `test/docs/kg-mcp-citations.test.ts` reached no
repository module. Serialisation held: turbo echoed `vitest run --no-file-parallelism
--maxWorkers=1` and the whole run used one vitest worker. The known flaky test `keeps a wiki tool
answering after a KG tool fails` ran uncontended and passed.

**Why it was fixed by attribution rather than by pasting.** The ratchet's own comment
(`test/package-selection-union.test.ts:74-82`) says a name appearing in that list "is a REGRESSION
TO INVESTIGATE, not a line to paste", and `kg-config-laziness` was admitted only because its
specifier must stay computed. This file's subject is the KG package, so a direct import was
available. But `test/**` is `WIKI_SIDE`, so the import itself would have been a boundary reach — and
`pnpm run lint:update` is reduction-only by design (`scripts/lint-ratchet.ts:32-35`), so it could not
record the allowance either. Hence the file moved into the package, to
`packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts`, importing `../core/lint/finding-id.js`
internally and attributed by directory clause: the ratchet is back to 35, `@repo/kg` is 731, and
neither `eslint-baseline.json` nor `eslint.config.mjs` was touched.

**Run 2 of the gate of record, at `22840905`: GREEN.** Exit `0`. Turbo reported `Tasks: 1 successful,
1 total`, `Time: 22m29.432s`, and no `Failed:` line; vitest reported `Test Files 1023 passed | 5
skipped (1028)`, `Tests 7394 passed | 12 skipped (7406)`, `Duration 1348.27s`. Zero failures. All 12
skips are expected groups: the `TYPESAFE_API_KEY` vendor contract (7, printed as "the vendor contract
is UNVERIFIED in this run"), three `AKS_TEST_GATEWAY` suites (4), and the hatch worker-env probe (1);
**zero** `LLMWIKI_TEST_ALLOW_NO_DATABASE` skips. The container printed `started … schema replayed` on
the run's own container, no stale adoption. The orphan ratchet printed `orphan=35 uncovered=0`.

**The population figure did not reconcile, stated rather than explained away.** The gate was
specified against `1020` files / `7351` tests; this branch's base already carried `1025` files /
`7364` tests, and the branch adds three test files (6 + 6 + 30 = 42 tests). Measured at HEAD: `1028`
files / `7406` tests. The `1020/7351` figure therefore predates this branch's base by 5 files and 13
tests, and it could not be reconstructed where it was taken.

**Two things still unproven.** Remote-side "nothing pushed" — offline evidence only: no
`refs/remotes/origin/feat/kg-finding-lifecycle`, no upstream configured. And the flake rate: the test
passed serially in both runs and fails 3 of 7 concurrent runs at baseline `7a4ca774`, but the rate
itself was never re-measured.
