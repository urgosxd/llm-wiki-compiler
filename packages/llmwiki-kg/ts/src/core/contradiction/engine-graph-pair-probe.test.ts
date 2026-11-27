/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/engine-graph-pair-probe.test.ts
 * @description The go/no-go probe (S1-S3): do seeded entity and relationship ROWS yield at least one
 * candidate pair through PRODUCTION retrieval, after `selectCandidatePairs`'s `touchedEntityIds`
 * filter?
 *
 * Two cases pin the two directions of that filter over the same seed: the change that touches the
 * shared subject is ADMITTED (two edges, one pair), and the change that touches an entity no edge
 * reaches is REJECTED (no edge, no pair). One direction alone would leave a filter that returns
 * everything indistinguishable from one that returns what it should.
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
import {
  SERVICE_ROWS,
  kgAxisStack,
  type EntityRow,
  type KgAxisFixture,
} from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { selectCandidatePairs } from "./candidates.js";
import { graphChangeFromCompile } from "./changeset.js";
import { relationshipEdgesOnTransaction } from "./neighbourhood-on-transaction.js";
import type { GraphChange } from "./types.js";

/**
 * The four rows every case seeds: `SERVICE_ROWS` and the fourth service no edge reaches.
 *
 * The outsider is not padding. Without a stored entity that EXISTS and is touched while no row is
 * incident to it, the rejecting direction of the filter cannot be measured at all.
 */
const PROBE_ROWS: readonly EntityRow[] = [...SERVICE_ROWS, { name: "service d", type: "SERVICE" }];

/** What one case seeded and measured: the entity ids, the two rows, and the change set built from them. */
interface ProbeSeed {
  /** The four entity ids, in stored order: subject, two objects, then the outsider. */
  readonly ids: readonly [string, string, string, string];
  /** The ids of the two `DEPENDS_ON` rows. */
  readonly written: readonly string[];
  /** The change set `graphChangeFromCompile` projected from whichever entity `touched` names. */
  readonly change: GraphChange;
}

/**
 * Seed four services and the two rows that leave the first one, then project the change set.
 *
 * Both cases measure these same rows and differ ONLY in `touched`: `subject` names the entity both
 * rows leave from, `outsider` names the fourth service neither row mentions. A short population is
 * refused rather than defaulted, because an `undefined` id would make the rejecting case vacuous.
 *
 * @param stack - The Stack to seed.
 * @param touched - Which stored entity the compile's change set names.
 * @returns The ids, the row ids and the projected change set.
 */
async function seedProbeStack(
  stack: KgAxisFixture,
  touched: "subject" | "outsider",
): Promise<ProbeSeed> {
  const [subject, firstObject, secondObject, outsider] = await stack.entities(PROBE_ROWS);
  if (
    subject === undefined ||
    firstObject === undefined ||
    secondObject === undefined ||
    outsider === undefined
  ) {
    throw new Error("the probe fixture stored fewer than four service entities");
  }
  const ids = [subject, firstObject, secondObject, outsider] as const;
  const written = await stack.relationships(ids, [
    ["DEPENDS_ON", 0, 1],
    ["DEPENDS_ON", 0, 2],
  ]);
  const touchedId = touched === "subject" ? subject : outsider;
  const change = graphChangeFromCompile(
    { entityIds: new Map([["touched", touchedId]]), writtenRelationships: written.length },
    stack.stackId,
  );
  return { ids, written, change };
}

describe("engine graph pair probe — do seeded rows reach the classifier's pair list?", () => {
  it("admits one candidate pair from two rows sharing a subject and a type", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stack = await kgAxisStack(client, "engine-graph-pair-probe");
      const seed = await seedProbeStack(stack, "subject");
      const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor(seed.change);
      const selection = selectCandidatePairs(edges, seed.change);

      // The change set names the shared subject alone, so both edges had to pass the filter.
      expect(seed.change.touchedEntityIds).toEqual([seed.ids[0]]);
      expect(seed.written.length).toBe(2);
      expect(edges.length).toBe(2);
      expect(selection.totalCandidates).toBe(1);
      expect(selection.candidates.length).toBe(1);
      const candidate = selection.candidates[0];
      expect([candidate?.touchedEdge.id, candidate?.peerEdge.id].sort()).toEqual([...seed.written].sort());
      expect([candidate?.touchedEdge.toEntityId, candidate?.peerEdge.toEntityId].sort()).toEqual(
        [seed.ids[1], seed.ids[2]].sort(),
      );
      expect(candidate?.touchedEdge.fromEntityId).toBe(seed.ids[0]);
      expect(candidate?.key).toBe(
        `${stack.stackId}|${seed.ids[0]}|DEPENDS_ON|${[seed.ids[1], seed.ids[2]].sort().join("|")}`,
      );
    });
  });

  it("admits nothing when the change touches an entity no edge reaches (S1)", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stack = await kgAxisStack(client, "engine-graph-pair-probe-negative");
      const seed = await seedProbeStack(stack, "outsider");
      const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor(seed.change);
      const selection = selectCandidatePairs(edges, seed.change);

      // The two rows exist and carry the pairable shape, yet neither is incident to the touched
      // entity, so retrieval's own scoping answers no edge and nothing can pair.
      expect(seed.written.length).toBe(2);
      expect(seed.change.touchedEntityIds).toEqual([seed.ids[3]]);
      expect(edges.length).toBe(0);
      expect(selection.totalCandidates).toBe(0);
      expect(selection.candidates.length).toBe(0);
    });
  });
});
