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
- **T2** — The retirement payload records its ground: `reason` and `actor` on `EdgeRetiredPayload` (caller-supplied, log-only, PROVIDED NOT VERIFIED as a LIMIT), the pure builder `edgeRetirement` requiring them by name, the one-way fold and the projection kept readable over historical rows that lack them, every producer updated, event fixtures, pins, docs and the event-side tests (RED then GREEN) — S2, S4, S5, S6 — `gentle-ai-worker` — status: pending — commit: pending close-out — Risk: item 1 (an appended event is permanent) + item 3 (a payload contract change)
- **T3** — The invocation surface carries the ground: `reason` and `actor` on the input of the MCP tool `retire_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/retire`, the required-vs-optional decision documented, the existing refusals kept and the argument refusals in the three shapes before any write, every tool enumeration, pin and doc updated and the tool/HTTP tests (RED then GREEN) — S3, S5, S6 — `gentle-ai-worker` — status: pending — commit: pending close-out — Risk: item 3 (a tool input and HTTP route contract change) + item 1 (an appended event is permanent)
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
