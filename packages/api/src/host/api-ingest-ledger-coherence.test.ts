/**
 * @file packages/api/src/host/api-ingest-ledger-coherence.test.ts
 * @description Door 1 of the two source-removal paths this change closes:
 * `POST /api/ingest` with `{"retract": true}`, the legacy inline removal.
 *
 * ## Why the assertion is the graph and not the status code
 *
 * Removing a source leaves `wiki.kg_extracted_chunks` behind unless the removal invalidates
 * it, and a re-ingest then reads every chunk hash as already extracted: no model call, no
 * entities, no relationships — while the ingest still answers `200`. "It did not throw" is
 * exactly the observation that passes on the defect, so the evidence is the graph payload a
 * graph view draws, read through `GET /domain/kg/stacks/:stackId/graph` BEFORE and AFTER.
 *
 * ## Why one case also probes the origin policy
 *
 * This ROUTE has no API key: its only credential is the viewer's origin policy. The probe
 * sends the removal with `Sec-Fetch-Site: cross-site` and asserts two things a rejected
 * mutation must both satisfy — the answer is the documented `403`, and the source's ledger
 * rows are still there. E7's incident was a route that answered while removing rows; a
 * status assertion alone would not have caught it either. The fixture configures the KG key,
 * so the graph READ below presents it as any client would; the removal itself still carries
 * no credential at all, which is what keeps this probe about the origin policy.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

// BEFORE the suite's other imports: it installs the environment they parse once, at load.
import {
  LEDGER_API_KEY,
  NOTE_ANSWER,
  NOTE_BODY,
  NOTE_REPEATS,
  bootIngestedWorld,
  cleanupLedgerWorlds,
  createLedgerWire,
  graphWithNodes,
} from "./chunk-ledger-fixtures.js";
import { afterEach, describe, expect, it } from "vitest";
import { extractedHashCount } from "./chunk-ledger-probe.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("api-ingest-ledger");

/** This suite's listener, through the doors' shared request shapes. */
const wire = createLedgerWire();

afterEach(cleanupLedgerWorlds);

/** The scratch project this door's world holds, and the prefix its root is named after. */
const WORLD = { prefix: "door1-ledger-", files: { "note.md": NOTE_BODY } } as const;

describe("removing a source through POST /api/ingest { retract: true }", () => {
  it("brings the source's graph back when the same document is ingested again", async () => {
    const { world } = await bootIngestedWorld(WORLD.prefix, WORLD.files, NOTE_ANSWER, NOTE_REPEATS);
    // NON-VACUITY: the same instrument reads the graph BEFORE the removal, so a zero
    // afterwards cannot be an unbound read or a route that never answers.
    await graphWithNodes(world, LEDGER_API_KEY);

    const removal = await wire.postIngest(world, { source: world.source, retract: true });
    expect(removal.status).toBe(200);
    expect(removal.body["retraction"]).toMatchObject({ status: "removed" });

    const again = await wire.postIngest(world, { source: world.source });
    expect(again.status).toBe(200);
    expect(again.body["error"]).toBeUndefined();

    // THE ASSERTION THAT FAILS ON THE DEFECT: with the ledger left behind, the re-ingest
    // extracts nothing and the graph this payload carries is empty.
    const after = await wire.graphOf(world, LEDGER_API_KEY);
    expect(after.node_count).toBeGreaterThan(0);
    expect(after.edge_count).toBeGreaterThan(0);
    expect(after.nodes.length).toBeGreaterThan(0);
    expect(after.edges.length).toBeGreaterThan(0);
  }, 180_000);
});

describe("the legacy removal's only credential: the viewer origin policy", () => {
  it("refuses a cross-site retraction and leaves the ledger rows in place", async () => {
    const { world, recorded } = await bootIngestedWorld(
      WORLD.prefix,
      WORLD.files,
      NOTE_ANSWER,
      NOTE_REPEATS,
    );

    const refused = await wire.postIngest(world, { source: world.source, retract: true }, {
      "sec-fetch-site": "cross-site",
    });

    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      error: { code: "forbidden", message: "rejected by origin policy" },
    });
    // Refused BEFORE any write: the skip decisions this Stack recorded are untouched.
    expect(await extractedHashCount(world.stackId, world.source)).toBe(recorded);
  }, 180_000);
});
