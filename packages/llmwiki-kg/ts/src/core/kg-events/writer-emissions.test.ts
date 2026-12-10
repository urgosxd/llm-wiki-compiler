/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/writer-emissions.test.ts
 * @description What each of the four writers that emitted NOTHING before this slice now states: the
 * exact payload, asserted field by field, because an empty `EXCEPT` cannot see three of them.
 *
 * ## Why the acceptance diff is not enough, and what this file adds
 *
 * `shadow-diff.test.ts` compares B2's columns. An approval and a compiled description both move
 * columns on that surface, so a wrong payload there shows up as a red diff — but the two catalog
 * decisions move NONE of B2's columns (`classification_state`, `canonical_type`, `support_state`,
 * `compatibility`, `jev_*`, the two versions are all excluded by B2's own list), so a
 * `NodeClassificationRecorded` that stated the wrong columns would still `EXCEPT` empty. The payload
 * assertions below are therefore the measurement for that writer, and they are also what says the
 * two backfeed arms chose the right KIND — a declaration where the row was absent, an approval where
 * it existed, a declaration on a free edge slot and a corroboration on an occupied one.
 *
 * ## Why `documentId: null` is asserted rather than tolerated
 *
 * A backfeed item is a reviewer's statement and no source document supports it, which is exactly the
 * fact `documentId: null` states (vocabulary.ts). A suite that only checked "an event appeared" would
 * pass for a payload that invented a document, and attribution is rebuilt from that field.
 */
import { afterAll, expect, it } from "vitest";

import { suiteDatabase } from "../../testing/suite-database.js";
import { initialKgState, kgGraphProjector } from "./index.js";
import type { KgGraphState } from "./index.js";
import { shadowDriver } from "./shadow-emission-harness.js";
import type { StoredKgEvent } from "./shadow-emission-harness.js";
import { readKgLog } from "./shadow-diff.js";
import {
  seedCorpusDocuments,
  SYNTHESIZED_TEXT,
  SYNTHESIZED_NODE,
  writeApprovals,
  writeClassifications,
  writeSynthesis,
} from "./writer-corpus-harness.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The writer-emission suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** Every event of one Stack, in registration order. */
async function eventsOf(stackId: string): Promise<readonly StoredKgEvent[]> {
  return driver.eventsOf(stackId);
}

/** Fold the whole log of one Stack, through the public projector. */
async function projectionOf(stackId: string): Promise<KgGraphState> {
  const events = await readKgLog(probe.url, stackId);
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

it.skipIf(skipped)(
  "an approval that INSERTS states a declaration naming no document, with its review markers",
  async () => {
    const stackId = await driver.newStack();
    await writeApprovals(probe.url, stackId);
    const events = await eventsOf(stackId);

    const declared = events.filter((event) => event.eventType === "NodeDeclared");
    // The corpus's approval declares TWO nodes and re-states neither at insert time.
    expect(declared.map((event) => event.payload["identityKey"]).sort()).toEqual([
      "review alpha",
      "review beta",
    ]);
    for (const event of declared) {
      expect(event.payload).toMatchObject({ documentId: null });
      expect(event.payload["provenance"]).toEqual({
        verified: true,
        sourceKind: "backfeed",
        pipeline: "human-review",
      });
    }
    const edgeDeclared = events.filter((event) => event.eventType === "EdgeDeclared");
    expect(edgeDeclared.map((event) => event.payload["documentId"])).toEqual([null]);
    expect(edgeDeclared[0]?.payload).toMatchObject({
      from: "review alpha",
      to: "review beta",
      type: "RELATES_TO",
      polarity: null,
      modality: null,
      predicate: "RELATES_TO",
    });
  },
);

it.skipIf(skipped)(
  "an approval that CORROBORATES states the approval, not a document's corroboration",
  async () => {
    const stackId = await driver.newStack();
    await writeApprovals(probe.url, stackId);
    const events = await eventsOf(stackId);

    const approved = events.filter((event) => event.eventType === "NodeApproved");
    expect(approved.map((event) => event.payload)).toEqual([
      expect.objectContaining({
        identityKey: "review alpha",
        confidence: 0.7,
        description: "the reviewer described this service at length",
        provenance: { verified: true, sourceKind: "backfeed", pipeline: "human-review" },
      }),
    ]);
    // No `NodeCorroborated` at all: the approval is not a document's contribution, which is the
    // distinction S20d minted the kind for.
    expect(events.filter((event) => event.eventType === "NodeCorroborated")).toEqual([]);
    const corroborated = events.filter((event) => event.eventType === "EdgeCorroborated");
    expect(corroborated.map((event) => event.payload)).toEqual([
      expect.objectContaining({
        from: "review alpha",
        to: "review beta",
        confidence: 0.9,
        documentId: null,
      }),
    ]);
  },
);

it.skipIf(skipped)("a compiled description states the replacement, and it replaces unconditionally", async () => {
  const stackId = await seedCorpusDocuments(driver);
  const written = await writeSynthesis(probe.url, stackId);
  const events = await eventsOf(stackId);

  expect(written.identityKey).toBe(SYNTHESIZED_NODE.toLowerCase());
  const synthesized = events.filter((event) => event.eventType === "NodeDescriptionSynthesized");
  expect(synthesized.map((event) => event.payload)).toEqual([
    {
      eventType: "NodeDescriptionSynthesized",
      identityKey: SYNTHESIZED_NODE.toLowerCase(),
      description: SYNTHESIZED_TEXT,
    },
  ]);
  // The comparison that makes this a different fact from R4's: the compiled text is SHORTER than the
  // stored one, and it wins anyway.
  expect(SYNTHESIZED_TEXT.length).toBeLessThan("gamma is stated first".length);
  const projection = await projectionOf(stackId);
  expect(projection.nodes.get(SYNTHESIZED_NODE.toLowerCase())?.description).toBe(SYNTHESIZED_TEXT);
});

it.skipIf(skipped)("a node's catalog decision states its own axis, and the fold keeps it apart", async () => {
  const stackId = await seedCorpusDocuments(driver);
  await writeClassifications(probe.url, stackId);
  const events = await eventsOf(stackId);

  const node = events.filter((event) => event.eventType === "NodeClassificationRecorded");
  expect(node.map((event) => event.payload)).toEqual([
    {
      eventType: "NodeClassificationRecorded",
      identityKey: "beta",
      classification: {
        state: "classified",
        canonicalType: "COMPANY",
        supportState: "supported",
        readout: {
          choice: "COMPANY",
          confidence: 0.82,
          topProbability: 0.91,
          model: "model-v1",
        },
        catalogVersion: "catalog-v1",
        classifierVersion: "classifier-v1",
      },
    },
  ]);
  // The two axes stay apart: the decision moved no verdict column and the fold recorded it on its own
  // field, which is the fact B2's excluded columns would otherwise hide.
  const projection = await projectionOf(stackId);
  expect(projection.nodes.get("beta")?.classification).toMatchObject({
    state: "classified",
    canonicalType: "COMPANY",
  });
  expect(projection.nodes.get("beta")?.verdict).toBe("accepted");
});

it.skipIf(skipped)("an edge's catalog decision names the slot and adds compatibility", async () => {
  const stackId = await seedCorpusDocuments(driver);
  const targets = await writeClassifications(probe.url, stackId);
  const events = await eventsOf(stackId);

  const edge = events.filter((event) => event.eventType === "EdgeClassificationRecorded");
  expect(edge.map((event) => event.payload)).toEqual([
    expect.objectContaining({
      ...targets.claim,
      classification: expect.objectContaining({
        state: "classified",
        canonicalType: "RELATES_TO",
        compatibility: "compatible",
        classifierVersion: "classifier-v1",
      }),
    }),
  ]);
  const projection = await projectionOf(stackId);
  const projected = [...projection.edges.values()].find(
    (one) => one.type === targets.claim.type,
  );
  expect(projected?.classification).toMatchObject({ compatibility: "compatible" });
});
