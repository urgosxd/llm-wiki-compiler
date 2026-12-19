# Retired reason and actor — the retirement event records its why and its who

Gap U2, closed on branch `fix/retired-reason-actor` off `main` `eb12a403`. The supersession events (`EdgeSuperseded`/`DocumentSuperseded`) record a caller-supplied `reason` and `actor` (log-only, PROVIDED, NOT VERIFIED); the retirement event does not, so a retirement is an act with no why and no who.

## Specs

### S1 — The gap, verbatim

> "The supersession events (`EdgeSuperseded`/`DocumentSuperseded`) record a caller-supplied `reason` and `actor` (log-only, PROVIDED, NOT VERIFIED — a stated LIMIT). **The retirement does not: `EdgeRetiredPayload` records no ground**, so a retirement is an act with no why and no who. Close it."

### S2 — The payload records the ground, verbatim

> "**Add `reason` and `actor` to `EdgeRetiredPayload`** (caller-supplied, log-only, PROVIDED NOT VERIFIED — mirror the wording and shape the supersession events use), through the **builder** (`edgeRetirement` in `emissions.ts`), the **fold**, and the **projection** as the existing pattern requires."

### S3 — The invocation surfaces, verbatim

> "**Add them to the input of the MCP tool `retire_relationship` and its HTTP twin** (the route `POST /stacks/:stackId/relationships/:relationshipId/retire`). **Decide whether they are required or optional and document the decision** — the minimal alternative is optional with a default; say which you chose and why. Keep the existing refusals working: `stack_not_found`, `edge_not_found`, `already_retired`, `already_superseded`, non-uuid refused before any query, argument refusals in the three shapes before any write."

### S4 — Historical records stay readable, verbatim

> "**Do not break existing records**: the historical `EdgeRetired` rows in the log were written without these fields — the fold/projection must stay readable over them (defaulting absent `reason`/`actor` to absent/null, never inventing a value)."

### S5 — Enumerations, docs, pins and producers, verbatim

> "**Update every enumeration, doc and pin the contract change touches** (`kg-mcp.md`, `kg-event-sourced-graph.md`, `mcp-payload-pins.md`, the payload/tool enumerations, any raw-text gate), **and the `refactor`/`source-forget` producer** that builds an `EdgeRetiredPayload` literal — it must now supply the new fields or the typecheck will say."

### S6 — Tests, verbatim

> "**Tests (RED first, then GREEN)**: the event records reason/actor; the refusal cases still refuse and change nothing; a pre-existing record without the fields still folds and projects; the tool/HTTP contract accepts and refuses as documented."

### S7 — Gates and limits, verbatim

> "TDD; repo limits (400-line files, 40-line functions/tests); `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=eb12a403 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.** Commit with Conventional messages. Report: branch + SHAs, the required-vs-optional decision and why, the events/tools/docs touched, RED→GREEN numbers, gate results, FAILED/SKIPPED/UNPROVEN. `Risk: item 3 (a contract change on the event payload, MCP tool input and HTTP route contract) + item 1 (appended events are permanent)`."

## Tasks

- **T1** — Open this feature contract: the document with S1-S7, the task rows and L1 — S1-S7 — `gentle-ai-worker` — status: done (L2) — commit: pending close-out
- **T2** — The retirement act records its ground: `reason` and `actor` on `EdgeRetiredPayload` (caller-supplied, log-only, PROVIDED NOT VERIFIED as a LIMIT; optional fields per the `extractedByModel` rule, required ground on the builder `edgeRetirement`), the one-way fold and the projection kept readable over historical rows that lack them, both producers addressed (`source-forget.ts` supplies the ground, `genesis.ts` leaves it absent), and `reason`/`actor` required non-blank on the input of the MCP tool `retire_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/retire`, the existing refusals kept and the argument refusals in the three shapes before any write, every enumeration, pin and doc updated and the tests (RED then GREEN) — S2, S3, S4, S5, S6 — `gentle-ai-worker` — status: pending — commit: pending close-out — Risk: item 1 (an appended event is permanent) + item 3 (a payload, tool-input and HTTP-route contract change)
- **T3** — (dropped: merged into T2 before the first source write — L3; the builder's required ground and the invocation input that carries it are one behavior, so a split would leave an intermediate commit that does not typecheck)
- **T4** — Feature close: whole-feature independent verification over S1-S7, every `Commit:` filled with the real SHA, the gates recorded in the Log, and the doc-only close-out commit — S7 — `gentle-ai-verify` + `gentle-ai-worker` — status: pending — commit: this commit

## Log

### L1 — the Manager's assignment, verbatim

```text
Project assignment for branch fix/retired-reason-actor:

Close gap **U2 — `EdgeRetiredPayload` carries no `reason`/`actor`** on `main` @ `eb12a403`. New branch off `eb12a403` in your own worktree. **No push. Do not touch the primary checkout / `main`.** Never touch `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`.

## The gap

The supersession events (`EdgeSuperseded`/`DocumentSuperseded`) record a caller-supplied `reason` and `actor` (log-only, PROVIDED, NOT VERIFIED — a stated LIMIT). **The retirement does not: `EdgeRetiredPayload` records no ground**, so a retirement is an act with no why and no who. Close it.

## What to build

1. **Add `reason` and `actor` to `EdgeRetiredPayload`** (caller-supplied, log-only, PROVIDED NOT VERIFIED — mirror the wording and shape the supersession events use), through the **builder** (`edgeRetirement` in `emissions.ts`), the **fold**, and the **projection** as the existing pattern requires.
2. **Add them to the input of the MCP tool `retire_relationship` and its HTTP twin** (the route `POST /stacks/:stackId/relationships/:relationshipId/retire`). **Decide whether they are required or optional and document the decision** — the minimal alternative is optional with a default; say which you chose and why. Keep the existing refusals working: `stack_not_found`, `edge_not_found`, `already_retired`, `already_superseded`, non-uuid refused before any query, argument refusals in the three shapes before any write.
3. **Do not break existing records**: the historical `EdgeRetired` rows in the log were written without these fields — the fold/projection must stay readable over them (defaulting absent `reason`/`actor` to absent/null, never inventing a value).
4. **Update every enumeration, doc and pin the contract change touches** (`kg-mcp.md`, `kg-event-sourced-graph.md`, `mcp-payload-pins.md`, the payload/tool enumerations, any raw-text gate), **and the `refactor`/`source-forget` producer** that builds an `EdgeRetiredPayload` literal — it must now supply the new fields or the typecheck will say.
5. **Tests (RED first, then GREEN)**: the event records reason/actor; the refusal cases still refuse and change nothing; a pre-existing record without the fields still folds and projects; the tool/HTTP contract accepts and refuses as documented.

## Gates and limits

TDD; repo limits (400-line files, 40-line functions/tests); `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=eb12a403 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.** Commit with Conventional messages. Report: branch + SHAs, the required-vs-optional decision and why, the events/tools/docs touched, RED→GREEN numbers, gate results, FAILED/SKIPPED/UNPROVEN. `Risk: item 3 (a contract change on the event payload, MCP tool input and HTTP route contract) + item 1 (appended events are permanent)`.
```

### L2 — T1 closure

T1 is closed by this document alone: `odd/tasks/retired-reason-actor.md` created with the three-line header, `## Specs` carrying S1-S7 verbatim, `## Tasks` listing T1-T4 with T1 `status: done`, and `## Log` carrying L1 verbatim and this L2. Docs-only slice: no source or test file was touched, and no runnable test applies to a markdown-only creation; structural readback of the created file is the observed proof. No slice boundary within the feature crosses here; T2, T3 and T4 remain pending.

### L3 — Lead decisions and convention gate before T2 (plan change: T3 merged into T2)

The work-unit split changed before the first source write: T3's scope is merged into T2 and its row is marked dropped. Reason: `edgeRetirement` will require its ground (`EdgeRetirementGround`), so the call site in `mcp/retire-relationship.ts` and the tool/route input that carries `reason` and `actor` are ONE behavior — splitting them would leave an intermediate commit that does not typecheck, and the tests, docs and code of one behavior are one unit.

Decisions taken by the Lead (binding for T2):

1. **Input contract: REQUIRED, non-blank, on both surfaces.** `retire_relationship` and `POST /stacks/:stackId/relationships/:relationshipId/retire` require `reason` and `actor`, each a non-blank string, refused before any write in the three shapes (`Error: '<field>' must be provided.`, `... must be a string.`, `... must not be blank.`) and answered 422 on the `body` axis by the route. Rationale: it mirrors the only decision-path precedent (`supersede_relationship`, `supersede_document`, the resolution answer: `reason` and `actor` required non-blank; the repository has NO optional-but-blank-refused input shape); the minimal alternative — optional with a default — would either invent a ground (forbidden by S4) or leave the gap open for every caller that omits it. This is a deliberate contract change on the tool input and the HTTP route body (Risk: item 3): the previously accepted empty body is now refused 422.
2. **Payload type: OPTIONAL fields.** `EdgeRetiredPayload` gains `readonly reason?: string; readonly actor?: string;`, with comment wording mirroring `EdgeSupersededPayload` (the reason free text, log-only; the actor PROVIDED, NOT VERIFIED as a LIMIT) and the `extractedByModel` rule for the declaration (absence stays ABSENT, never invented), because historical `EdgeRetired` records exist without them (S4). The builder `edgeRetirement(claim, ground)` REQUIRES the ground — that is what makes the typecheck speak at the producer, as S5 asks.
3. **Fold and projection: unchanged.** The ground is log-only, exactly as `EdgeSuperseded`'s reason and actor: `retireEdge` stays `withEdge(state, { ...edge, retired: true })`, `KgEdgeState`, `canonicalJson`, `live-rows.ts` and `clock-projection.ts` gain nothing, and no column is written for the ground. "Through the fold and the projection as the existing pattern requires" means the fold stays a total reader over payloads with AND without the fields, and the projection stays live-column-free for the ground.
4. **Producers.** `core/source-forget.ts` (`retireRelationshipsOnlySupportedBy`) supplies the ground through the builder: `reason: "sources alone supported this edge"`, `actor: "source-forget"` — the path has no caller identity and states itself, PROVIDED NOT VERIFIED as every actor here is. `core/kg-events/genesis.ts` builds its `EdgeRetired` literal from an estate row that carries only `retired`: no ground exists there and none is invented — the optional fields stay ABSENT and a comment states it. The `KG_EVENT_SAMPLES.EdgeRetired` fixture gains a representative ground because it samples a new event, not a historical row. There is NO `refactor` producer of `EdgeRetired` at `eb12a403` (verified: the only literals are `genesis.ts:403` and `fixtures.ts`, plus the builder's own return); S5's `refactor`/`source-forget` names the producer path that exists.
5. **Refusals kept, none widened.** `retire_relationship` keeps its three domain refusals (`stack_not_found`, `edge_not_found`, `already_retired`), a non-uuid `relationshipId` refused `edge_not_found` before any query, and argument refusals in the three shapes before any write. `already_superseded` is a refusal of `supersede_relationship`, NOT of `retire_relationship` (it does not exist there at `eb12a403`); it stays working (its suites run green) and is NOT newly added to the retirement tool — adding a fourth domain refusal would widen a contract S3 does not ask to change. The retirement route's refusal `switch` is made explicit (every code named, no `default: undefined`), so a dropped case cannot answer 200.
6. **Convention gate.** Skill selected: `/home/urgosxd/.pi/agent/skills/local-docs/SKILL.md` (mandatory for the docs edits); `engineering-architecture` is NOT applicable (no module/layer/architecture decision; the change transcribes the in-repo `EdgeSuperseded` precedent). Convention: optional payload fields per `extractedByModel`, required builder ground per `edgeSupersession`/`documentSupersession` (`requireGroundPart`, sentences `EdgeRetired requires a reason` / `EdgeRetired requires an actor`), ground log-only per the edge-supersession axis, required non-blank tool/route input per `supersede_relationship` (`checkedField`, `nonBlankText`), and success payloads do NOT echo `reason` or `actor`.
7. **Prose that the change falsifies** in `docs/kg-mcp.md`, `docs/kg-event-sourced-graph.md`, `docs/mcp-payload-pins.md` (a sentence saying the retirement event carries no reason or actor, or that the tool takes no ground) is corrected to what is true in the same work unit, never by deleting an assertion.
