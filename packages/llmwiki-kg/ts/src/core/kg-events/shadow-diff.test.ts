/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-diff.test.ts
 * @description S7's acceptance criteria, measured: the projection rebuilt from the log is IDENTICAL
 * to the live tables — `EXCEPT` empty in both directions — and replaying the same log twice produces
 * the same bytes.
 *
 * ## What the corpus is, and why every document in it is there
 *
 * One deterministic sequence written ONLY through the public document path
 * (`registerDocumentRow` → `consolidateEntityRows` → `consolidateRelationshipRowsDetailed`), which
 * is B1's population. No random names, no clock, no order the write path did not choose: two runs
 * produce the same log, and the expected event count is a constant below. Each document exists to
 * reach a rule the fold implements:
 *
 * - `origin` declares two nodes plus a description, a node the ontology REFUSES, and a node it will
 *   keep refusing; and two edges between one pair — one of them so that a second predicate can fold
 *   onto the SAME type slot (R6).
 * - `corroborator` is a second source: a NEW contribution (the `+0.05` bump), a description that
 *   wins by LENGTH, a refusal that is UPGRADED to an acceptance, a second refusal that keeps the
 *   FIRST reason, and an edge asserted again with a higher confidence (R1, R2) under a different
 *   predicate (R6).
 * - `replayed` is `origin` re-stated: the same label is the same document, so
 *   `registerDocumentRow` resolves one row, the entity pass records no contribution and states
 *   nothing at all, and the edge pass still runs its upsert.
 * - `retyped` asserts the same pair with a DIFFERENT `type`, which is a NEW stream by stream
 *   identity — two topics, never an update (S14).
 *
 * The forget path is deliberately absent: `forgetDocumentRows` DELETES rows while
 * `NodeRetired`/`EdgeRetired` mean "closes validity", so the vocabulary cannot carry a hard delete
 * and T5's Log records the exclusion instead of hiding it (L9, item 3).
 *
 * ## Why the evidence is printed
 *
 * `expect(...).toEqual(...)` says a comparison happened. The criterion is the NUMBER the `EXCEPT`
 * returned, so {@link describeMeasurement} prints every surface in both directions and the run's
 * output carries `0` and `0` — the same discipline as quoting a coverage table instead of "tests
 * pass". A non-empty diff prints the differing rows, so a red run names what diverged.
 *
 * ## Why one case tampers with the fold
 *
 * A comparison that cannot go red is not evidence. {@link oneTamperedSubject} moves one node's
 * confidence by `0.01`, appends `" tampered"` to one edge's predicate and drops one attribution from
 * each side, and the case asserts the comparator reports exactly those differences and nothing
 * elsewhere. That is the permanent form of "inject a deliberate difference and quote the red": the
 * injection is committed, so the comparator's ability to fail cannot be lost without a failing test.
 *
 * Nothing here reads internal storage: the log is read through the store, the projection through
 * the public projector, the live rows through SQL over B2's columns. The one `console.log` is the
 * evidence this file exists to produce.
 */
import type { StoredEvent } from "@repo/foundation/graph-events";
import { edgeStreamKey } from "@repo/foundation/graph-events";
import { afterAll, expect, it } from "vitest";

import { suiteDatabase } from "../../testing/suite-database.js";
import { canonicalJson, initialKgState, kgGraphProjector } from "./index.js";
import type { KgEventPayload, KgGraphState } from "./index.js";
import { edge, node, shadowDriver } from "./shadow-emission-harness.js";
import type { DocumentWrite, WriteOutcome } from "./shadow-emission-harness.js";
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

/** The declaration both refused nodes share, so the corpus's two refusals differ in what matters. */
const REFUSED = {
  confidence: 0.5,
  ontologyVerdict: "rejected",
  ontologyRejectionReason: "UNKNOWN_ENTITY_TYPE",
} as const;

/** The first document: every arm of a first write, and the R6 slot opened by its own predicate. */
const ORIGIN: DocumentWrite = {
  label: "origin",
  nodes: [
    node("Alpha"),
    node("Beta"),
    node("Gamma", { description: "gamma is stated first", confidence: 0.6 }),
    node("Acme", { ...REFUSED, type: "ALIEN", ontologyOffendingType: "ALIEN" }),
    node("Zed", { ...REFUSED, type: "BLOB", ontologyOffendingType: "BLOB" }),
  ],
  edges: [
    edge("Alpha", "Beta", "RELATES_TO", { predicate: "relates to" }),
    edge("Alpha", "Beta", "DEJA_SIN_EFECTO", { predicate: "deja sin efecto" }),
  ],
};

/** The second source: a bump, a longer description, an upgrade, a second refusal and R1/R2/R6. */
const CORROBORATOR: DocumentWrite = {
  label: "corroborator",
  nodes: [
    node("Alpha", { confidence: 0.6, description: "Alpha pays the invoices for every tenant" }),
    node("Beta"),
    node("Gamma", { confidence: 0.9 }),
    node("Acme", { type: "COMPANY" }),
    node("Zed", {
      type: "THING",
      ontologyVerdict: "rejected",
      ontologyRejectionReason: "SUBJECT_TYPE_NOT_IN_DOMAIN",
      ontologyOffendingType: "THING",
    }),
  ],
  edges: [
    edge("Alpha", "Beta", "RELATES_TO", {
      predicate: "corroborates",
      description: "the second source says more about the relation",
      confidence: 0.9,
    }),
    edge("Alpha", "Beta", "DEJA_SIN_EFECTO", {
      predicate: "deja_sin_efecto",
      description: "the absorbed assertion own words",
      confidence: 0.9,
    }),
  ],
};

/** The same label, so the same document re-stating itself: no contribution, nothing new. */
const REPLAYED: DocumentWrite = ORIGIN;

/** The same pair, a DIFFERENT type: a new stream, which is what re-typing is (S3, S14). */
const RETYPED: DocumentWrite = {
  label: "retyped",
  nodes: [node("Alpha"), node("Beta")],
  edges: [
    edge("Alpha", "Beta", "OPPOSES", { predicate: "opposes", description: "the retyped claim", confidence: 0.8 }),
  ],
};

/** The corpus, in write order. */
const CORPUS: readonly DocumentWrite[] = [ORIGIN, CORROBORATOR, REPLAYED, RETYPED];

/**
 * The event count the corpus produces, measured and then pinned: 5 nodes × 3 events plus 2 edges ×
 * 2 (origin) = 19; 5 nodes × 3 plus 2 edges × 2 (corroborator) = 19; 2 edges × 1 (the replay runs
 * only the edge upsert, because the node pass recorded no contribution) = 2; 2 nodes × 3 plus 1 edge
 * × 2 (retyped) = 8.
 */
const CORPUS_EVENTS = 48;

/** Both directions empty, spelled once so a mismatch prints the actual difference. */
const NO_DIFFERENCE: SurfaceDiff = {
  logNotInTable: { count: 0, sample: [] },
  tableNotInLog: { count: 0, sample: [] },
};

/** The three edge slots the corpus opens between the same two nodes, by their identity tuple. */
const EDGE_SLOTS = ["RELATES_TO", "DEJA_SIN_EFECTO", "OPPOSES"].map((type) =>
  edgeStreamKey({ from: "alpha", to: "beta", type, polarity: null, modality: null }),
);

/** Fold one log from the empty state, through the public projector. */
function fold(events: readonly StoredEvent<KgEventPayload>[]): KgGraphState {
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/** A fresh Stack holding the whole corpus, and what each of its four documents reported. */
async function corpusStack(): Promise<{ stackId: string; outcomes: readonly WriteOutcome[] }> {
  const stackId = await driver.newStack();
  const outcomes: WriteOutcome[] = [];
  for (const write of CORPUS) outcomes.push(await driver.writeDocument(stackId, write));
  return { stackId, outcomes };
}

it.skipIf(skipped)(
  "the log rebuilds the live tables: EXCEPT is empty in both directions (S7, first criterion)",
  async () => {
    const { stackId } = await corpusStack();
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));

    expect(measured.events).toBe(CORPUS_EVENTS);
    expect([measured.projectedNodes, measured.projectedEdges]).toEqual([5, 3]);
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
  "replaying the same log twice is byte-identical, and a fold resumed from partway agrees (S7)",
  async () => {
    const { stackId } = await corpusStack();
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
    const resumed = events.slice(cut).reduce(
      (state, event) => kgGraphProjector.apply(state, event),
      prefix,
    );
    expect(canonicalJson(resumed)).toBe(canonicalJson(first));
    // And the cut is a real one: a prefix alone is not the whole projection, so the assertion above
    // is about continuing a fold rather than about two states that were already equal.
    expect(canonicalJson(prefix)).not.toBe(canonicalJson(first));
  },
);

it.skipIf(skipped)(
  "the corpus reaches the rules it claims, and the collision R6 reports is the one it made",
  async () => {
    const { stackId, outcomes } = await corpusStack();
    const projection = fold(await readKgLog(probe.url, stackId));
    const alpha = projection.nodes.get("alpha");
    const acme = projection.nodes.get("acme");
    const zed = projection.nodes.get("zed");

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
    expect(outcomes[1]?.collisions.map((one) => [one.predicate, one.storedPredicate])).toEqual([
      ["corroborates", "relates to"],
      ["deja_sin_efecto", "deja sin efecto"],
    ]);
  },
);

it.skipIf(skipped)("a re-typed edge is a NEW stream, never an update of the old one (S14)", async () => {
  const { stackId } = await corpusStack();
  const events = await readKgLog(probe.url, stackId);
  const byStream = new Map<string, string[]>();
  for (const event of events) {
    if (event.streamKind !== "edge") continue;
    byStream.set(event.streamKey, [...(byStream.get(event.streamKey) ?? []), event.eventType]);
  }

  expect([...byStream.keys()].sort()).toEqual([...EDGE_SLOTS].sort());
  for (const types of byStream.values()) {
    expect(types.filter((type) => type === "EdgeDeclared")).toHaveLength(1);
  }
  expect(events.filter((event) => event.eventType === "EdgeRetired")).toEqual([]);
  expect(await driver.countsOf(stackId)).toMatchObject({ entities: 5, edges: 3 });
});

it.skipIf(skipped)(
  "the comparison is not vacuous: one injected difference per surface is reported as a difference",
  async () => {
    const { stackId } = await corpusStack();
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
