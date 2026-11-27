/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/engine-graph-pair-probe.test.ts
 * @description The go/no-go probe (S1-S3): do seeded entity and relationship ROWS yield at least one
 * candidate pair through PRODUCTION retrieval, after `selectCandidatePairs`'s `touchedEntityIds`
 * filter?
 *
 * ## What this probe answers, and where it deliberately stops
 *
 * It stops at the PAIR LIST. Nothing here is billable and nothing here opens a socket: no JEV client
 * is imported or constructed, `assessSemanticConflict`, `runContradictionEngine` and
 * `assessCommittedContradictions` are never called. The question is purely whether the projection
 * admits a pair at all, so a NO answer costs nothing — the end-to-end design changes before a billed
 * call is ever spent.
 *
 * ## Why the seed is shaped the way it is
 *
 * Two merely INCIDENT edges are not a pair. `candidatesWithin` (`candidates.ts:182`) groups by
 * `(fromEntityId, type)` and keeps only the ordering where the two `toEntityId` values differ
 * (`candidates.ts:190`), so a pair needs two edges of ONE type leaving ONE subject toward two
 * objects. The seed writes exactly that collision SHAPE, and the change set touches only the shared
 * subject, so the pair is admitted THROUGH `touchedEntityIds` (`candidates.ts:270`) rather than
 * around it.
 *
 * ## Why `graphChangeFromCompile` is the entry point (S2)
 *
 * The change is built by production code from the rows this test seeded, because `prepareIngest`
 * (`routes/ingest/compile-chunks.ts:802`) is module-private and the full ingest path is not
 * drivable. That projection (`changeset.ts:98`) is the last production step before the committed
 * seam, so the seam stays under test instead of being bypassed with a hand-written `GraphChange`.
 */
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { SERVICE_ROWS, kgAxisStack } from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { selectCandidatePairs } from "./candidates.js";
import { graphChangeFromCompile } from "./changeset.js";
import { relationshipEdgesOnTransaction } from "./neighbourhood-on-transaction.js";

describe("engine graph pair probe — do seeded rows reach the classifier's pair list?", () => {
  it("admits one candidate pair from two rows sharing a subject and a type", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stack = await kgAxisStack(client, "engine-graph-pair-probe");
      const ids = await stack.entities(SERVICE_ROWS);
      const [subject, firstObject, secondObject] = [ids[0] ?? "", ids[1] ?? "", ids[2] ?? ""];
      const written = await stack.relationships(ids, [
        ["DEPENDS_ON", 0, 1],
        ["DEPENDS_ON", 0, 2],
      ]);
      const change = graphChangeFromCompile(
        { entityIds: new Map([["service a", subject]]), writtenRelationships: written.length },
        stack.stackId,
      );

      const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor(change);
      const selection = selectCandidatePairs(edges, change);

      // The change set names the shared subject alone, so both edges had to pass the filter.
      expect(change.touchedEntityIds).toEqual([subject]);
      expect(written.length).toBe(2);
      expect(edges.length).toBe(2);
      expect(selection.totalCandidates).toBe(1);
      expect(selection.candidates.length).toBe(1);
      const candidate = selection.candidates[0];
      expect([candidate?.touchedEdge.id, candidate?.peerEdge.id].sort()).toEqual([...written].sort());
      expect([candidate?.touchedEdge.toEntityId, candidate?.peerEdge.toEntityId].sort()).toEqual(
        [firstObject, secondObject].sort(),
      );
      expect(candidate?.touchedEdge.fromEntityId).toBe(subject);
      expect(candidate?.key).toBe(
        `${stack.stackId}|${subject}|DEPENDS_ON|${[firstObject, secondObject].sort().join("|")}`,
      );
    });
  });
});
