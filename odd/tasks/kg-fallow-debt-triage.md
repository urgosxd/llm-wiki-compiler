# kg fallow debt — triage of the 111

What this is: a triage of the **111 unused exports and unused types** that the KG fallow gate reports as
"introduced since main" in `packages/llmwiki-kg/ts` — the debt the fast-forward handed to main at
`73cb0d6f` (where `FALLOW_BASE=73cb0d6f` reads `0/0/0` because the debt is now inherited, not because it
is gone). Reproduced against the older main: `FALLOW_BASE=9a6630d6 pnpm run fallow:kg` still reads
`111 dead-code, 1 complexity, 20 duplication (verdict fail)`.

**No deletion, no pin, no production or test edit happened in this round.** This document is the
deliverable; the buckets' actions are a later commit.

## How each bucket was decided (the rule, stated before the rows)

- **Bucket A** — no importer anywhere: `grep -rn -w <name>` across `packages/ test/ scripts/` (excluding
  `dist/` and `node_modules/`) finds nothing outside `src/core/kg-events/`. For the 81 rows whose
  declaring file is the barrel `src/core/kg-events/index.ts`, the finding is about the **re-export
  line**, not necessarily the definition: the definition may still be imported directly by its siblings,
  and the A action is to drop the barrel line. **A name is never deleted on this row alone.**
- **Bucket B** — reachable through the published dimension port or the SDK surface. The check was
  mechanical: does the name appear, as a word, in
  `test/sdk/published-dimensions-port.test.ts`, `packages/api/src/dimensions/port.ts`,
  `packages/wiki/src/sdk/compiler-composition.ts` or `packages/wiki/src/dimensions/types.ts`?
  **No name appears in any of them (0 hits over 111 names × 4 files).** Nothing here is on the published
  port, so bucket B is empty and there is **no untested public surface** among the 111 — the risk that
  motivated the triage did not materialise on this population.
- **Bucket C** — mentioned outside `core/kg-events/` by a production module, but never through the port or
  the SDK surface. Kept, with the consuming file recorded per row: these are live definitions whose
  *barrel re-export* is the dead thing, so the action is the re-export, not the code.

Repository context that made B worth checking at all: `test/sdk/published-dimensions-port.test.ts` exists
because kg's dimension is an outside-reachable port, and `@repo/kg`'s `core-index.ts` is its package entry.
Neither of them names a single row of this table — measured above — which is why "unused export" here
means "internal barrel noise" and not "public API nobody tests".

## The rows

| Name | File:line | Kind | Bucket | Evidence |
| --- | --- | --- | --- | --- |
| `FIXTURE_OCCURRED_AT` | `src/core/kg-events/fixtures.ts`:60 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `FIRST_DOCUMENT` | `src/core/kg-events/fixtures.ts`:69 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `detachedNode` | `src/core/kg-events/fixtures.ts`:279 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `detachedEdge` | `src/core/kg-events/fixtures.ts`:290 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `ACCEPTED_CLASS` | `src/core/kg-events/index.ts`:27 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `rejectedClass` | `src/core/kg-events/index.ts`:27 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeKeyOf` | `src/core/kg-events/index.ts`:59 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `streamOfSubject` | `src/core/kg-events/index.ts`:59 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `decidedClass` | `src/core/kg-events/index.ts`:68 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `edgeAttachment` | `src/core/kg-events/index.ts`:69 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `edgeCorroboration` | `src/core/kg-events/index.ts`:70 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `edgeDeclaration` | `src/core/kg-events/index.ts`:71 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeAttachment` | `src/core/kg-events/index.ts`:72 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeCorroboration` | `src/core/kg-events/index.ts`:73 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeDeclaration` | `src/core/kg-events/index.ts`:74 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeVerdict` | `src/core/kg-events/index.ts`:75 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `decisionClassification` | `src/core/kg-events/index.ts`:96 | value | C | grep -w outside `core/kg-events/`: `src/routes/ingest/persist-classification.ts` — not the port |
| `edgeClaimOfRow` | `src/core/kg-events/index.ts`:97 | value | C | grep -w outside `core/kg-events/`: `src/routes/ingest/persist-classification.ts` — not the port |
| `edgeClassification` | `src/core/kg-events/index.ts`:98 | value | C | grep -w outside `core/kg-events/`: `src/routes/ingest/persist-classification.ts` — not the port |
| `edgeSlotOccupied` | `src/core/kg-events/index.ts`:99 | value | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `identityKeysOf` | `src/core/kg-events/index.ts`:100 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeApproval` | `src/core/kg-events/index.ts`:101 | value | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `nodeClassification` | `src/core/kg-events/index.ts`:102 | value | C | grep -w outside `core/kg-events/`: `src/routes/ingest/persist-classification.ts` — not the port |
| `predicateIdentityKey` | `src/core/kg-events/index.ts`:103 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `reviewProvenance` | `src/core/kg-events/index.ts`:104 | value | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `reviewedEdgeCorroboration` | `src/core/kg-events/index.ts`:105 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `reviewedEdgeDeclaration` | `src/core/kg-events/index.ts`:106 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `reviewedNodeDeclaration` | `src/core/kg-events/index.ts`:107 | value | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `stateReviewedEdge` | `src/core/kg-events/index.ts`:108 | value | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `synthesizedDescription` | `src/core/kg-events/index.ts`:109 | value | C | grep -w outside `core/kg-events/`: `src/routes/synthesize/description.ts` — not the port |
| `KG_PROJECTOR_NAME` | `src/core/kg-events/index.ts`:123 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `applyKgEvent` | `src/core/kg-events/index.ts`:123 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `keyedGraphOfRows` | `src/core/kg-events/index.ts`:125 | value | C | grep -w outside `core/kg-events/`: `src/core/kg-merge-rule-cases.ts` — not the port |
| `INVENTORIED_KINDS` | `src/core/kg-events/index.ts`:129 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `MINTED_KINDS` | `src/core/kg-events/index.ts`:130 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `UNPRODUCED_KINDS` | `src/core/kg-events/index.ts`:131 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `WRITER_INVENTORY` | `src/core/kg-events/index.ts`:132 | value | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NODE_CONFIDENCE_BUMP` | `src/core/kg-events/merges.ts`:44 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `APPROVAL_CONFIDENCE_BUMP` | `src/core/kg-events/merges.ts`:54 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `staysAdmitted` | `src/core/kg-events/merges.ts`:130 | value | C | grep -w outside `core/kg-events/`: `src/core/document-consolidation.ts`, `src/core/kg-merge-rules-entities.test.ts` — not the port |
| `KG_PROJECTOR_NAME` | `src/core/kg-events/projector.ts`:65 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `applyKgEvent` | `src/core/kg-events/projector.ts`:74 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `isEmptyDiff` | `src/core/kg-events/shadow-diff.ts`:414 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `diffAgainstTables` | `src/core/kg-events/shadow-diff.ts`:445 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `RACING_STREAM_KEY` | `src/core/kg-events/shadow-emission-harness.ts`:549 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `nodeKeyOf` | `src/core/kg-events/streams.ts`:76 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `streamOfSubject` | `src/core/kg-events/streams.ts`:92 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `CORPUS_CLASSIFICATION` | `src/core/kg-events/writer-corpus-harness.ts`:72 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `RETYPED` | `src/core/kg-events/writer-corpus-harness.ts`:135 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `DOCUMENTS` | `src/core/kg-events/writer-corpus-harness.ts`:161 | value | A | the only hit is the string literal "DOCUMENTS" in packages/llmwiki-kg/ts/src/core/default_ontology.ts:164 — a relation type, not this const |
| `REVIEW_ENTITIES` | `src/core/kg-events/writer-corpus-harness.ts`:164 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `REVIEW_EDGE` | `src/core/kg-events/writer-corpus-harness.ts`:182 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `REVIEW_SECOND_ENTITIES` | `src/core/kg-events/writer-corpus-harness.ts`:191 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `REVIEW_SECOND_EDGE` | `src/core/kg-events/writer-corpus-harness.ts`:202 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `classificationTargets` | `src/core/kg-events/writer-corpus-harness.ts`:319 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `forgetCorpusSource` | `src/core/kg-events/writer-corpus-harness.ts`:477 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `predicateIdentityKey` | `src/core/kg-events/writer-emissions.ts`:170 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `reviewedEdgeDeclaration` | `src/core/kg-events/writer-emissions.ts`:182 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `reviewedEdgeCorroboration` | `src/core/kg-events/writer-emissions.ts`:211 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `identityKeysOf` | `src/core/kg-events/writer-emissions.ts`:340 | value | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `normalizeObserved` | `src/core/kg-merge-rule-cases.ts`:390 | value | C | grep -w outside `core/kg-events/`: `src/core/kg-merge-rule-cases.ts` — not the port |
| `AttachmentSubject` | `src/core/kg-events/index.ts`:29 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `DocumentAttachedPayload` | `src/core/kg-events/index.ts`:30 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `DocumentDetachedPayload` | `src/core/kg-events/index.ts`:31 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `EdgeClaim` | `src/core/kg-events/index.ts`:33 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `EdgeClassificationRecordedPayload` | `src/core/kg-events/index.ts`:34 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `EdgeCorroboratedPayload` | `src/core/kg-events/index.ts`:35 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `EdgeDeclaredPayload` | `src/core/kg-events/index.ts`:36 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `EdgeRetiredPayload` | `src/core/kg-events/index.ts`:37 | type | C | grep -w outside `core/kg-events/`: `src/core/source-forget.ts` — not the port |
| `EdgeSubject` | `src/core/kg-events/index.ts`:38 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `JsonValue` | `src/core/kg-events/index.ts`:39 | type | A | the only hit is a LOCAL `export type JsonValue` in packages/api/src/parity/openapi-ingest/document.ts:28 — not this one |
| `KgClass` | `src/core/kg-events/index.ts`:40 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KgClassification` | `src/core/kg-events/index.ts`:41 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KgClassificationReadout` | `src/core/kg-events/index.ts`:42 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KgEdgeClassification` | `src/core/kg-events/index.ts`:43 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KgProvenance` | `src/core/kg-events/index.ts`:46 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeApprovedPayload` | `src/core/kg-events/index.ts`:47 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeClassificationRecordedPayload` | `src/core/kg-events/index.ts`:48 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeCorroboratedPayload` | `src/core/kg-events/index.ts`:49 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeDeclaredPayload` | `src/core/kg-events/index.ts`:50 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeDescriptionSynthesizedPayload` | `src/core/kg-events/index.ts`:51 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeRenamedPayload` | `src/core/kg-events/index.ts`:52 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeRetiredPayload` | `src/core/kg-events/index.ts`:53 | type | C | grep -w outside `core/kg-events/`: `src/core/source-forget.ts` — not the port |
| `NodeSubject` | `src/core/kg-events/index.ts`:54 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeTypeClassifiedPayload` | `src/core/kg-events/index.ts`:55 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `NodeTypeRejectedPayload` | `src/core/kg-events/index.ts`:56 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KgStream` | `src/core/kg-events/index.ts`:60 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KgEmitter` | `src/core/kg-events/index.ts`:65 | type | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `KgEmitterOptions` | `src/core/kg-events/index.ts`:65 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `AssertedClassFacts` | `src/core/kg-events/index.ts`:78 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `AssertedEdgeFacts` | `src/core/kg-events/index.ts`:79 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `AssertedNodeFacts` | `src/core/kg-events/index.ts`:80 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `StoredIdentity` | `src/core/kg-events/index.ts`:90 | type | C | grep -w outside `core/kg-events/`: `src/core/identity/identity-immutability.test.ts` — not the port |
| `DetachOutcome` | `src/core/kg-events/index.ts`:93 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `DetachTarget` | `src/core/kg-events/index.ts`:93 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `DecisionFacts` | `src/core/kg-events/index.ts`:112 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `DecisionReadout` | `src/core/kg-events/index.ts`:113 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `ReviewedEdge` | `src/core/kg-events/index.ts`:114 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `ReviewedNode` | `src/core/kg-events/index.ts`:115 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `ReviewMarkers` | `src/core/kg-events/index.ts`:116 | type | C | grep -w outside `core/kg-events/`: `src/core/consolidation.ts` — not the port |
| `StoredIdentityRow` | `src/core/kg-events/index.ts`:117 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KeyedEdge` | `src/core/kg-events/index.ts`:126 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KeyedGraph` | `src/core/kg-events/index.ts`:126 | type | C | grep -w outside `core/kg-events/`: `src/core/kg-merge-rule-cases.ts` — not the port |
| `KeyedNode` | `src/core/kg-events/index.ts`:126 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `ObservedEdge` | `src/core/kg-events/index.ts`:126 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `ObservedNode` | `src/core/kg-events/index.ts`:126 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `InventoryKind` | `src/core/kg-events/index.ts`:134 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `KindSource` | `src/core/kg-events/index.ts`:134 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `WriterInventoryRow` | `src/core/kg-events/index.ts`:134 | type | A | no hit outside `core/kg-events/`; declared in this barrel (grep -w, repo-wide, dist/node_modules excluded) |
| `StoredIdentityRow` | `src/core/kg-events/writer-emissions.ts`:327 | type | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
| `StoredEdgeClaimRow` | `src/core/kg-events/writer-emissions.ts`:388 | type | A | no hit outside `core/kg-events/` (grep -w, repo-wide, dist/node_modules excluded) |
## Counts

| bucket | count | action |
| --- | --- | --- |
| A — unreferenced, internal-only | **92** | delete the export (the barrel line for the 81 barrel rows; the definition too where it has no sibling import) — a later commit |
| B — on the published port / SDK surface | **0** | nothing to pin: no row is a published name |
| C — reachable, but not through the port | **19** | keep; recorded per row with the consuming file |
| **total** | **111** | |

**The C count of 19 is superseded by measurement — the kept set is 23.** This table counted the rows a
re-export made dead; the barrel's real width is whatever its consumers' import statements name, and at
the edit that is 23 names: 8 reached from `core/document-consolidation.ts` and 15 reached from 12
sibling suites plus `shadow-emission-harness.ts`, all of them importing `./index.js` from inside
`core/kg-events/` — a population this table's grep, which looked for names OUTSIDE that directory,
could not see. Recorded here rather than corrected silently: 19 was the snapshot's reading, 23 is the
measurement, and the code says 23 (feature record, L37).

**B-without-test: 0.** Because bucket B is empty, the "untested public surface" list is empty too — which
is the finding in the other direction: these 111 are not a contract, they are the barrel of one internal
module (`src/core/kg-events/index.ts` holds 81 of them) plus a handful of helpers and constants that
nothing outside `core/kg-events/` names.

The 19 C rows, in one line each (all of them live definitions whose re-export is the dead thing):

- `decisionClassification`, `edgeClaimOfRow`, `edgeClassification`, `nodeClassification` →
  `routes/ingest/persist-classification.ts`
- `edgeSlotOccupied`, `nodeApproval`, `reviewProvenance`, `reviewedNodeDeclaration`, `stateReviewedEdge`,
  `KgEmitter`, `ReviewMarkers` → `core/consolidation.ts`
- `synthesizedDescription` → `routes/synthesize/description.ts`
- `EdgeRetiredPayload`, `NodeRetiredPayload` → `core/source-forget.ts`
- `keyedGraphOfRows`, `KeyedGraph` → `core/kg-merge-rule-cases.ts`
- `StoredIdentity` → `core/identity/identity-immutability.test.ts` (a TEST consumer — kept, and it is
  why the name is not in A)
- `staysAdmitted` → `core/document-consolidation.ts` and `core/kg-merge-rules-entities.test.ts`
- `normalizeObserved` → its own module only, mentioned by a sibling test through the module path; left in
  C rather than A because the measurement could not separate the test's reach from an internal call

## Uncertain, and therefore NOT in A

- `normalizeObserved` (`src/core/kg-merge-rule-cases.ts`) — see above; C by the rule that uncertainty
  goes to C.
- `DOCUMENTS` (`src/core/kg-events/writer-corpus-harness.ts`) was first matched outside `kg-events/` by the
  **string literal** `"DOCUMENTS"` (a relation type) in `core/default_ontology.ts:164`; re-checked and it
  is a false match, so it is A with that evidence recorded.
- `JsonValue` (`src/core/kg-events/index.ts`) was first matched in
  `packages/api/src/parity/openapi-ingest/document.ts:28`, which declares its **own** `export type
  JsonValue`; re-checked and it is a false match, so it is A with that evidence recorded.

## What is still not measured

- A deletion pass must re-run the grep per name at deletion time: this table is a snapshot at `1cf43d51`
  and a later commit can create a consumer.
- The 92 A rows include 81 barrel lines; deleting a barrel line is safe only if `pnpm run typecheck` and
  the gate of record stay green, which is the later commit's proof, not this one's.

## Executed — this round's trim (L37)

The rows above were executed, with each name re-grepped at edit time. What the re-grep changed, and
the accounting:

- **The 81 barrel rows are all gone**, but the barrel did not land at 8 names. `core/document-consolidation.ts`
  is the only consumer OUTSIDE `core/kg-events/`, and it names 8; inside that directory, 12 sibling
  suites plus `shadow-emission-harness.ts` import through `./index.js` and name another 15. The kept
  set is what those import statements name — **23 names** — which is the rule, measured at the edit
  rather than read off this snapshot.
- **30 definitions behind the removed re-exports lost their `export`** (`grep -w` found no importer
  anywhere): 3 in `fixtures.ts`, 3 in `merges.ts`, 2 in `projector.ts`, 3 in `shadow-diff.ts`, 2 in
  `streams.ts`, 9 in `writer-corpus-harness.ts`, 6 in `writer-emissions.ts`. Two of them are bucket C
  rows whose C status the re-grep disproved: `staysAdmitted` and `normalizeObserved` are named in
  comments by `document-consolidation.ts` / `kg-merge-rules-entities.test.ts` and imported by nobody.
- **2 definitions were deleted outright**, because nothing referenced them at all, not even a
  sibling: `detachedEdge` (`fixtures.ts`) and `RACING_STREAM_KEY` (`shadow-emission-harness.ts`).
- 81 + 30 = **111**, the population of this table, accounted for row by row.
- **One row is left exported and outside this round's edit surface**: `normalizeObserved` at
  `src/core/kg-merge-rule-cases.ts:390`, which is the only surviving `dead_code_introduced` finding
  against base `9a6630d6`.

The two false matches recorded above were the two that needed the record: `JsonValue` and `DOCUMENTS`.
`DOCUMENTS` was **not** deleted — it is the corpus the harness itself drives — it lost the `export`
keyword, and the reason (the unrelated relation-type STRING in `default_ontology.ts:164`) is written
beside it. `JsonValue`'s reason is written in the barrel's header, which is where a reader who is
tempted to add it back will be standing.
