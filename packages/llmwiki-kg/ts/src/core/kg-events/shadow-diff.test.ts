/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-diff.test.ts
 * @description S7's acceptance criteria, measured over EVERY writer: the projection rebuilt from the
 * log is IDENTICAL to the live tables — `EXCEPT` empty in both directions on all four surfaces — and
 * replaying the same log twice produces the same bytes.
 *
 * ## Why the corpus is no longer the extraction path alone
 *
 * S20b says the criterion holds across all five writers, so a corpus written by one of them would be
 * a green that means nothing about the other four. The corpus therefore comes from
 * `writer-corpus-harness.ts`: a document ingest, an approval that inserts and one that corroborates, a
 * compiled description, a catalog decision about a node and about an edge, and a forget that closes
 * what its source alone supported. Each document in it exists to reach a rule the fold implements —
 * see that module's header for the case-by-case list.
 *
 * ## Why a case asserts the LOG carries every writer's fact
 *
 * `EXCEPT` returning zero is necessary and not sufficient: a writer that emits NOTHING leaves the
 * tables unchanged and is invisible to a diff that only compares B2's columns. The classification
 * columns are the sharpest example — they are outside B2 entirely, so a decision that stated no event
 * would still `EXCEPT` empty. The event-type set is therefore asserted separately, per writer, so
 * "all five writers emit" is a measurement rather than an inference from an empty diff.
 *
 * ## Why the evidence is printed
 *
 * `expect(...).toEqual(...)` says a comparison happened. The criterion is the NUMBER the `EXCEPT`
 * returned, so {@link describeMeasurement} prints every surface in both directions and the run's
 * output carries `0` and `0` four times — the same discipline as quoting a coverage table instead of
 * "tests pass". A non-empty diff prints the differing rows, so a red run names what diverged.
 *
 * ## Why one case tampers with the fold
 *
 * A comparison that cannot go red is not evidence. {@link oneTamperedSubject} moves one node's
 * confidence by `0.01`, appends `" tampered"` to one edge's predicate and drops one attribution from
 * each side, and the case asserts the comparator reports exactly those differences and nothing
 * elsewhere. That is the permanent form of "inject a deliberate difference and quote the red": the
 * injection is committed, so the comparator's ability to fail cannot be lost without a failing test.
 *
 * Nothing here reads internal storage: the log is read through the store, the projection through the
 * public projector, the live rows through SQL over B2's columns. The `console.log`s are the evidence
 * this file exists to produce.
 */
import type { StoredEvent } from "@repo/foundation/graph-events";
import { edgeStreamKey } from "@repo/foundation/graph-events";
import { afterAll, expect, it } from "vitest";

import { suiteDatabase } from "../../testing/suite-database.js";
import { canonicalJson, cloneKgState, initialKgState, kgGraphProjector } from "./index.js";
import type { KgEventPayload, KgGraphState } from "./index.js";
import { shadowDriver } from "./shadow-emission-harness.js";
import {
  CORROBORATOR,
  ORIGIN,
  REPLAYED,
  writeAllWritersCorpus,
} from "./writer-corpus-harness.js";
import { describeMeasurement, measureShadowDiff, oneTamperedSubject, readKgLog } from "./shadow-diff.js";
import type { SurfaceDiff } from "./shadow-diff.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The shadow-diff suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/**
 * The event count the corpus produces, measured and then pinned.
 *
 * The extraction path alone is 48 (T6's number, unchanged by this slice): 5 nodes x 3 + 2 edges x 2
 * for `origin`, the same for `corroborator`, 2 edges x 1 for the replay, and 2 nodes x 3 + 1 edge x 2
 * for `retyped`. `doomed` adds 2 nodes x 3 + 1 edge x 2 = 8, and the forget adds two `NodeRetired`,
 * one `EdgeRetired` and three `DocumentDetached` = 6. The two approvals add two declarations, one
 * approval, one edge declaration and one edge corroboration = 5. The synthesis adds 1 and the two
 * catalog decisions add 2.
 */
const CORPUS_EVENTS = 71;

/** Both directions empty, spelled once so a mismatch prints the actual difference. */
const NO_DIFFERENCE: SurfaceDiff = {
  logNotInTable: { count: 0, sample: [] },
  tableNotInLog: { count: 0, sample: [] },
};

/** The three edge slots the corpus opens between Alpha and Beta, by their identity tuple. */
const EDGE_SLOTS = ["RELATES_TO", "DEJA_SIN_EFECTO", "OPPOSES"].map((type) =>
  edgeStreamKey({ from: "alpha", to: "beta", type, polarity: null, modality: null }),
);

/** Fold one log from the empty state, through the public projector. */
function fold(events: readonly StoredEvent<KgEventPayload>[]): KgGraphState {
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

it.skipIf(skipped)(
  "the log rebuilds the live tables: EXCEPT is empty in both directions (S7, first criterion)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(probe.url, driver);
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));

    expect(measured.events).toBe(CORPUS_EVENTS);
    expect([measured.projectedNodes, measured.projectedEdges]).toEqual([9, 5]);
    expect(measured.diff).toEqual({
      nodes: NO_DIFFERENCE,
      edges: NO_DIFFERENCE,
      entityAttribution: NO_DIFFERENCE,
      edgeAttribution: NO_DIFFERENCE,
    });
    expect(measured.empty).toBe(true);
  },
);

it.skipIf(skipped)(
  "every writer of the two tables stated its fact, so the empty diff is not four silent writers",
  async () => {
    const { stackId } = await writeAllWritersCorpus(probe.url, driver);
    const events = await readKgLog(probe.url, stackId);
    const kinds = new Set(events.map((event) => event.eventType));

    // One group per writer, each naming the kind only that writer states.
    for (const kind of [
      "NodeDeclared", // the extraction path (and the approval's insert arm)
      "NodeTypeClassified",
      "NodeTypeRejected",
      "DocumentAttached",
      "NodeApproved", // core/consolidation.ts, the corroborating approval
      "EdgeDeclared",
      "EdgeCorroborated",
      "NodeDescriptionSynthesized", // routes/synthesize/description.ts
      "NodeClassificationRecorded", // routes/ingest/persist-classification.ts
      "EdgeClassificationRecorded",
      "NodeRetired", // core/source-forget.ts
      "EdgeRetired",
      "DocumentDetached",
      "DocumentForgotten", // core/document-consolidation.ts, the document's own validity (S23)
    ]) {
      expect([kind, kinds.has(kind)]).toEqual([kind, true]);
    }
  },
);

it.skipIf(skipped)(
  "replaying the same log twice is byte-identical, and a fold resumed from partway agrees (S7)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(probe.url, driver);
    const events = await readKgLog(probe.url, stackId);
    const first = fold(events);
    const second = fold(events);

    expect(events).toHaveLength(CORPUS_EVENTS);
    // NOT `toEqual`: the claim is that two passes over one log produce the same BYTES, which is
    // what a checkpoint comparison can rest on.
    expect(canonicalJson(second)).toBe(canonicalJson(first));
    expect(canonicalJson(first)).not.toBe(canonicalJson(initialKgState()));

    const cut = Math.floor(events.length / 2);
    const prefix = fold(events.slice(0, cut));
    const prefixBytes = canonicalJson(prefix);
    // The fold OWNS the state it is handed and mutates it (S30), so a resume that must leave the
    // checkpoint it started from intact copies it once: one copy per snapshot, not one per event.
    const resumed = events.slice(cut).reduce(
      (state, event) => kgGraphProjector.apply(state, event),
      cloneKgState(prefix),
    );
    expect(canonicalJson(resumed)).toBe(canonicalJson(first));
    // And the cut is a real one: a prefix alone is not the whole projection, so the assertion above
    // is about continuing a fold rather than about two states that were already equal.
    expect(prefixBytes).not.toBe(canonicalJson(first));
  },
);

it.skipIf(skipped)(
  "the corpus reaches the rules it claims, and the collision R6 reports is the one it made",
  async () => {
    const { stackId, documents, approvals } = await writeAllWritersCorpus(probe.url, driver);
    const projection = fold(await readKgLog(probe.url, stackId));
    const alpha = projection.nodes.get("alpha");
    const acme = projection.nodes.get("acme");
    const zed = projection.nodes.get("zed");
    const reviewed = projection.nodes.get("review alpha");

    expect([alpha?.confidence, alpha?.description]).toEqual([
      0.8,
      "Alpha pays the invoices for every tenant",
    ]);
    expect(acme).toMatchObject({ verdict: "accepted", type: "COMPANY", reason: null, offending: null });
    expect(zed).toMatchObject({
      verdict: "rejected",
      type: "BLOB",
      reason: "UNKNOWN_ENTITY_TYPE",
      offending: "BLOB",
    });
    // The approval's two rules: the +0.1 bump and the longer description winning (R4's comparison,
    // applied to the candidate an approval carries).
    expect([reviewed?.confidence, reviewed?.description]).toEqual([
      expect.closeTo(0.8, 6),
      "the reviewer described this service at length",
    ]);
    expect(approvals.map((one) => [one.entitiesAbsorbed, one.relationshipsAbsorbed])).toEqual([
      [2, 1],
      [1, 1],
    ]);
    expect(documents[1]?.collisions.map((one) => [one.predicate, one.storedPredicate])).toEqual([
      ["corroborates", "relates to"],
      ["deja_sin_efecto", "deja sin efecto"],
    ]);
  },
);

it.skipIf(skipped)("a re-typed edge is a NEW stream, never an update of the old one (S14)", async () => {
  const { stackId } = await writeAllWritersCorpus(probe.url, driver);
  const events = await readKgLog(probe.url, stackId);
  const byStream = new Map<string, string[]>();
  for (const event of events) {
    if (event.streamKind !== "edge") continue;
    byStream.set(event.streamKey, [...(byStream.get(event.streamKey) ?? []), event.eventType]);
  }

  for (const slot of EDGE_SLOTS) expect(byStream.has(slot)).toBe(true);
  for (const types of byStream.values()) {
    expect(types.filter((type) => type === "EdgeDeclared")).toHaveLength(1);
  }
  // The forget is the only retirer in the corpus, and it closes the source nothing else supported.
  expect(events.filter((event) => event.eventType === "EdgeRetired")).toHaveLength(1);
  expect(await driver.countsOf(stackId)).toMatchObject({ entities: 9, edges: 5 });
});

it.skipIf(skipped)(
  "the comparison is not vacuous: one injected difference per surface is reported as a difference",
  async () => {
    const { stackId } = await writeAllWritersCorpus(probe.url, driver);
    const measured = await measureShadowDiff(probe.url, stackId, oneTamperedSubject);
    console.log(describeMeasurement(measured));

    expect(measured.diff.nodes).toMatchObject({
      logNotInTable: { count: 1, sample: [expect.stringContaining('identity_key="alpha"')] },
      tableNotInLog: { count: 1 },
    });
    expect(measured.diff.edges).toMatchObject({
      logNotInTable: { count: 1, sample: [expect.stringContaining("tampered")] },
      tableNotInLog: { count: 1 },
    });
    expect(measured.diff.entityAttribution).toMatchObject({
      logNotInTable: { count: 0 },
      tableNotInLog: { count: 1 },
    });
    expect(measured.diff.edgeAttribution).toMatchObject({
      logNotInTable: { count: 0 },
      tableNotInLog: { count: 1 },
    });
    expect(measured.empty).toBe(false);
  },
);

it.skipIf(skipped)("the replayed document is the same row, and its node pass states nothing", async () => {
  const stackId = await driver.newStack();
  const origin = await driver.writeDocument(stackId, ORIGIN);
  await driver.writeDocument(stackId, CORROBORATOR);
  const before = await readKgLog(probe.url, stackId);
  const replayed = await driver.writeDocument(stackId, REPLAYED);
  const appended = (await readKgLog(probe.url, stackId)).slice(before.length);

  expect(replayed.documentId).toBe(origin.documentId);
  expect(appended.map((event) => [event.eventType, event.streamKind])).toEqual([
    ["EdgeCorroborated", "edge"],
    ["EdgeCorroborated", "edge"],
  ]);
});
