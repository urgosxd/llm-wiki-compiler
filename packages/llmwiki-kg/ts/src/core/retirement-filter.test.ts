/**
 * @file packages/llmwiki-kg/ts/src/core/retirement-filter.test.ts
 * @description A row carrying the retirement mark is absent from a graph read, and a row without it
 * is still served (S3).
 *
 * ## Why the mark is written by the case and not by the product
 *
 * Nothing marks a row yet: retraction still deletes (T3 replaces those two statements), so the only
 * way to prove the filter does anything is for the case to stamp `retired_at` itself. The stamp is a
 * fixture write on the case's own connection, which is exactly the seam the product will use later —
 * the column, not a second table, is the whole mechanism.
 *
 * ## Why the cases read through `readStackGraph`
 *
 * The claim under test is a property of the READ, not of the clause: an entity read that forgets the
 * fragment still answers, and only the payload shows it. `readStackGraph` is the public read that
 * carries one entity statement and one relationship statement (plus the count that must agree with
 * the page), so one call proves the three statements answer the same population.
 *
 * ## What each case would have proved without the mark
 *
 * Both cases assert the UNMARKED rows are still returned beside the marked one's absence. A filter
 * that dropped the table — the plausible bug, since splicing `retired_at is null` onto the wrong
 * alias produces an error or an empty page rather than a wrong name — would pass a bare absence
 * assertion and fail the second half.
 */
import { describe, expect, it } from "vitest";

import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";
import type { StackGraphDto } from "./stack_graph.js";
import { readStackGraph } from "./stack_graph.js";

/** Everything a caller does not narrow: the wide confidence floor and a page above both cases. */
const WIDE = { minConfidence: 0, limit: 50 } as const;

/** The payload of one read, refusing the resolver's error instead of asserting around it. */
async function readGraph(fixture: KgAxisFixture): Promise<StackGraphDto> {
  const result = await readStackGraph(fixture.db, { ...WIDE, stackId: fixture.stackId });
  if (!result.ok) throw new Error(`readStackGraph refused the fixture Stack: ${result.error.body.detail}`);
  return result.value;
}

describe("a retired graph row is absent from the read that would serve it (S3)", () => {
  it("drops the marked entity and keeps the entities beside it", async () => {
    await withKgAxisFixture("retirement-entity", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }, { name: "Ledger" }]);
      const ada = ids.get("Ada");
      if (ada === undefined) throw new Error("the fixture stored no entity named Ada");
      await fixture.client`update ontology_entities set retired_at = now() where id = ${ada}`;

      const graph = await readGraph(fixture);

      expect(graph.nodes.map((node) => node.label)).toEqual(["Acme", "Ledger"]);
      expect(graph.node_count).toBe(2);
      expect(graph.truncated).toBe(false);
    });
  });

  it("drops the marked edge and keeps the edge beside it", async () => {
    await withKgAxisFixture("retirement-edge", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }]);
      const [kept, retired] = await fixture.relationships(
        [...ids.values()],
        [
          ["EMPLOYS", 0, 1],
          ["MENTIONS", 0, 1],
        ],
      );
      if (kept === undefined || retired === undefined) {
        throw new Error("the fixture stored fewer than the two edges the case names");
      }
      await fixture.client`update ontology_relationships set retired_at = now() where id = ${retired}`;

      const graph = await readGraph(fixture);

      expect(graph.edges.map((edge) => edge.type)).toEqual(["EMPLOYS"]);
      expect(graph.edge_count).toBe(1);
      expect(graph.node_count).toBe(2);
    });
  });
});
