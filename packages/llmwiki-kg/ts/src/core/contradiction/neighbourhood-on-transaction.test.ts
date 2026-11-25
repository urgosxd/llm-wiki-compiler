/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.test.ts
 * @description S2: the DB-backed `RelationshipEdgeSource` — it answers the edges of the compile's
 * change set and nothing else, incident in EITHER direction, scoped to the change set's own stack,
 * and it reads nothing at all when the compile touched no entity.
 *
 * ## What each case is for
 *
 * The port exists so the engine's input is the GRAPH DIFF rather than the whole graph, so the two
 * claims worth measuring are the diff's boundary and its emptiness. The boundary case stores a
 * cycle and asks for the edges incident to ONE of it, which is the shape a compile's change set
 * really has: two edges of the cycle are incident (one from, one to), the third is not, and a row
 * on a second Stack is never retrieved whatever it touches. The empty case is the guard that keeps
 * an untouched compile from issuing an `IN ()` — a statement PostgreSQL refuses, which would turn
 * a free run into a failed ingest.
 */
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { SERVICE_ROWS, kgAxisStack } from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { relationshipEdgesOnTransaction } from "./neighbourhood-on-transaction.js";

describe("relationshipEdgesOnTransaction — the compile's neighbourhood, and only it", () => {
  it("answers the edges incident to the touched entities, in either direction and in its own stack", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stack = await kgAxisStack(client, "neighbourhood-source");
      const other = await kgAxisStack(client, "neighbourhood-source-foreign");
      const ids = await stack.entities(SERVICE_ROWS);
      const path = [ids[0] ?? "", ids[1] ?? "", ids[2] ?? ""];
      const touched = path[0] ?? "";
      const written = await stack.relationships(path, [
        ["DEPENDS_ON", 0, 1],
        ["DEPENDS_ON", 1, 2],
        ["DEPENDS_ON", 2, 0],
      ]);
      const foreignIds = await other.entities([{ name: "x" }, { name: "y" }]);
      await other.relationships(foreignIds, [["DEPENDS_ON", 0, 1]]);

      const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor({
        stackId: stack.stackId,
        touchedEntityIds: [touched],
        writtenRelationships: written.length,
      });

      // a→b leaves the touched entity and c→a arrives at it; b→c touches it at neither end.
      expect(edges.map((edge) => edge.id).sort()).toEqual([written[0], written[2]].sort());
      expect(edges.map((edge) => edge.fromName).sort()).toEqual(["service a", "service c"]);
      expect(edges.every((edge) => edge.stackId === stack.stackId)).toBe(true);
    });
  });

  it("reads no neighbourhood at all when the change set touched no entity", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stack = await kgAxisStack(client, "neighbourhood-source-empty");
      const ids = await stack.entities(SERVICE_ROWS);
      await stack.relationships([ids[0] ?? "", ids[1] ?? ""], [["DEPENDS_ON", 0, 1]]);

      const edges = await relationshipEdgesOnTransaction(createDatabase(client)).edgesFor({
        stackId: stack.stackId,
        touchedEntityIds: [],
        writtenRelationships: 1,
      });

      expect(edges).toEqual([]);
    });
  });
});
