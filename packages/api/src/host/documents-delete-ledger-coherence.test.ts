/**
 * @file packages/api/src/host/documents-delete-ledger-coherence.test.ts
 * @description Door 2 of the two source-removal paths this change closes:
 * `DELETE /stacks/:stackId/documents/:doc_id`, served by the KG app under the host's
 * `/stacks` hand-off.
 *
 * ## Why the graph is read by a LABEL the second extraction invents
 *
 * This door does not retire graph rows: it deletes the document row and lets the support
 * rows cascade, so the entities and edges of the FIRST ingest survive it. A plain
 * "the graph is non-empty again" assertion would therefore pass on the defect, because the
 * old rows were never gone. The evidence is growth instead: the extraction double answers a
 * DIFFERENT graph on the re-ingest, and the case asserts, through
 * `GET /domain/kg/stacks/:stackId/graph`, that the node and edge only that second answer
 * names are present afterwards. With the ledger left behind, no extraction runs at all, so
 * the answer is never asked for and neither row can appear.
 *
 * ## Why the bytes are written back between the removal and the re-ingest
 *
 * `deleteDocument` deletes the row and THEN unlinks the row's `storage_path` — that is its
 * documented order. The re-ingest reads the file, so the case restores the identical body
 * before asking again; a source hash, once the row is gone, is free to be registered again.
 *
 * ## Why the key is configured before the KG modules are imported
 *
 * The KG routers are guarded by `createRequireApiKey(config)` bound to the KG's module-level
 * config singleton, parsed from the environment when that module is first imported. Only an
 * assignment that has already happened by then gives a configured key instead of the fail-open
 * default, which is what makes the auth probe below a real refusal rather than a pass. The
 * assignment lives in `./chunk-ledger-fixtures.js` for that reason and is imported first: the
 * ordering is ESM evaluation of the import graph, the same property
 * `test/dimensions/kg-runtime-provider-env.ts` already depends on for the provider variables.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

// BEFORE the KG imports below: it installs the environment they parse once, at load.
import {
  LEDGER_API_KEY,
  NOTE_ANSWER,
  NOTE_BODY,
  NOTE_REPEATS,
  bootIngestedWorld,
  cleanupLedgerWorlds,
  createLedgerWire,
  rearmLedgerExtraction,
  type LedgerWorld,
} from "./chunk-ledger-fixtures.js";
import { INVALID_API_KEY_DETAIL } from "../../../llmwiki-kg/ts/src/auth.js";
import { writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { extractedHashCount } from "./chunk-ledger-probe.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

/** The entity ONLY the re-ingest's answer names, which is what makes the assertion live. */
const INVENTED_LABEL = "contralor";

/** What the extraction double answers for the RE-ingest, after the ledger is forgotten. */
const SECOND_ANSWER = {
  triplets: [
    {
      subject: { type: "role", name: INVENTED_LABEL },
      relation: { type: "firma" },
      object: { type: "document", name: "informe" },
    },
  ],
  entities: [{ type: "role", name: INVENTED_LABEL }],
};

/** The scratch project this door's world holds, and the prefix its root is named after. */
const WORLD = { prefix: "door2-ledger-", files: { "note.md": NOTE_BODY } } as const;

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("kg-documents-ledger");

/** This suite's listener, through the doors' shared request shapes. */
const wire = createLedgerWire();

afterEach(cleanupLedgerWorlds);

/**
 * The one document row a world's Stack holds, by its public id.
 *
 * @param world - The world whose Stack to list.
 * @returns The row's id, which the delete route addresses.
 */
async function onlyDocumentId(world: LedgerWorld): Promise<string> {
  const documents = await wire.documentsOf(world, LEDGER_API_KEY);
  expect(documents).toHaveLength(1);
  return String(documents[0]?.["id"]);
}

describe("removing a source through DELETE /stacks/:stackId/documents/:doc_id", () => {
  it("extracts the re-ingested document again instead of reusing the old ledger", async () => {
    const { world } = await bootIngestedWorld(WORLD.prefix, WORLD.files, NOTE_ANSWER, NOTE_REPEATS);
    const before = await wire.graphOf(world, LEDGER_API_KEY);
    expect(before.node_count).toBeGreaterThan(0);
    expect(before.nodes.map((node) => node.label)).not.toContain(INVENTED_LABEL);

    const docId = await onlyDocumentId(world);
    expect((await wire.deleteDocument(world, docId, LEDGER_API_KEY)).status).toBe(204);

    // `deleteDocument` unlinks the row's storage_path; the re-ingest needs the same bytes back.
    await writeFile(world.source, NOTE_BODY, "utf-8");
    await rearmLedgerExtraction(SECOND_ANSWER, NOTE_REPEATS);
    expect((await wire.postIngest(world, { source: world.source })).status).toBe(200);

    // THE ASSERTIONS THAT FAIL ON THE DEFECT: with the ledger left behind, no extraction runs,
    // so the second answer is never asked for and neither its node nor its edge can appear.
    const after = await wire.graphOf(world, LEDGER_API_KEY);
    expect(after.node_count).toBeGreaterThan(before.node_count);
    expect(after.edge_count).toBeGreaterThan(before.edge_count);
    expect(after.nodes.map((node) => node.label)).toContain(INVENTED_LABEL);
  }, 180_000);
});

describe("the KG document delete keeps its api-key guard", () => {
  it("refuses a caller with no credential and leaves the ledger row in place", async () => {
    const { world, recorded } = await bootIngestedWorld(
      WORLD.prefix,
      WORLD.files,
      NOTE_ANSWER,
      NOTE_REPEATS,
    );
    const docId = await onlyDocumentId(world);

    const refused = await wire.deleteDocument(world, docId);

    expect(refused.status).toBe(401);
    expect(JSON.parse(refused.text)).toEqual({ detail: INVALID_API_KEY_DETAIL });
    // Refused BEFORE any write: the document row and the skip decisions are both untouched.
    expect(await onlyDocumentId(world)).toBe(docId);
    expect(await extractedHashCount(world.stackId, world.source)).toBe(recorded);
  }, 180_000);
});
