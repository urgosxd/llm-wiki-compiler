# Deleting a source must remove its traces in BOTH dimensions

Feature: `fix/delete-source`, base `main @ 3e87c3c2`. Surface: `DELETE /stacks/:stackId/sources/:identity`.
Goal: prove by test that removing a source removes its wiki AND graph traces, and fix the wiki hole the test finds.

## Specs

**S1** — Removing a source through the public surface must remove its traces in BOTH dimensions: after
a successful removal the source must no longer be reported as a live source by the public wiki read
(MCP `wiki_status` / its row-backed listing), not merely vanish from the KG.

**S2** — KG traces must be gone: its `stack_documents` row, its `kg_extracted_chunks` ledger entries,
and every entity/edge whose only support was that source.

**S3** — Everything else must stay: a second, unrelated ingested source keeps every row it had
(document, live source row, page, ledger, its sole-support entity, its own edge), and an entity/edge
also supported by that second source survives.

**S4** — Absence must carry attribution: every asserted zero names which zero it is and is paired with
the pre-removal nonzero count of the same rows, so "removed" cannot be confused with "never created".

**S5** — Proof runs through the public interface (ingest → remove → public reads); a direct database
read is allowed only where no public read exists for that row, and the test must say so in a comment
naming the missing read.

**S6** — The test must state, in the file, what it cannot reach (deliberately kept page content with
`orphaned` frontmatter, `curated_links`/citations which have no retraction path) instead of widening
an assertion to cover it. The same statement names `document_chunks` and `kg_evidence`: both leave
through `on delete cascade` from the removed `stack_documents` row (`kg/db/schema.sql:89`, `:624-625`)
and neither has a public read, so asserting them would mean a direct database read of a row the test
could not attribute by name.

## Tasks

- T1 — `packages/api/src/host/api-source-retraction-both-dimensions.test.ts`: ingest A and B into one Stack, remove A, assert both dimensions; observe RED (S1-S6).
- T2 — `packages/api/src/host/api-source-retraction.ts`: mark the source retracted inside the same transaction; observe GREEN (S1-S3).
- T3 — gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:tests`, `lint`, `fallow:ci`, `vitest related`.
- T4 — independent verification of the wiki/KG split and the neighbour's rows.

## Log

**L1** — the user's request, verbatim:

> haz una rama fix-delete-source, haz un test que corrobore que la compilación de eliminación funciona, o sea remueve referencias y filas tanto en wiki como en KG de un source, hasta donde se pueda y mejor si se puede todo
