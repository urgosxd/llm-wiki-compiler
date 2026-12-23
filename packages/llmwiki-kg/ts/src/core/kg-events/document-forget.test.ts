/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/document-forget.test.ts
 * @description S23 as EVIDENCE: a document leaving a Stack is a FACT AT ITS OWN GRAIN, stated once
 * per document row by the same statement that marks the row, so `stack_documents.forgotten_at` is
 * rebuilt from the log instead of inferred from the attributions it closed.
 *
 * ## Why the fact needed its own event
 *
 * L29 measured the gap: the boundary compared `forgotten_at` against the projection's ATTRIBUTION
 * closure, and that equality held only while the two marks moved together. A document that left the
 * Stack and a document whose attribution was closed are two facts, and no event in the vocabulary
 * stated the first — so a rebuild could not state it at all. T13's document row was closed by a
 * statement the log never described, and the two `detached`-less cases below are the two shapes that
 * exposed it: a forget can mark a document that supported NOTHING (nothing to infer from), and the
 * closure can run without the mark (nothing to infer it from either).
 *
 * ## Why the mark and the event are asserted TOGETHER
 *
 * The Manager's condition 2 for this extension: "the event is written by the same writer that sets
 * `forgotten_at`, in the same transaction, never by a second path — the whole point is that the mark
 * and the fact are inseparable". One writer means one observable: after a forget, the log states the
 * document exactly once and the row is marked; a repeated forget states nothing and moves no
 * instant. A second path that marked a document without stating it is measured the other way round
 * in `shadow-diff-validity.test.ts`, where the boundary is what catches it.
 *
 * ## Why the fold's cases carry no database
 *
 * They are the rule, not the write path: the document's own set grows on `DocumentForgotten` and
 * shrinks on `DocumentAttached` (the revival S21e already performs on the row). A rule that needed a
 * database would be a rule a rebuild could not apply from the log alone.
 */
import { afterAll, describe, expect, it } from "vitest";

import { nodeStreamKey } from "@repo/foundation/graph-events";
import { forgetDocumentRows } from "../document-consolidation.js";
import { attachedNode, declaredNode, fixtureEvent, forgottenDocument } from "./fixtures.js";
import { initialKgState, kgGraphProjector, streamOf } from "./index.js";
import type { DocumentForgottenPayload, KgEventPayload, KgGraphState } from "./index.js";
import {
  documentMarks,
  documentSourceOf,
  foldedLog,
  inTransaction,
  node,
  shadowFixtureContext,
} from "./shadow-emission-harness.js";
import type { DocumentMark } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { readKgLog } from "./shadow-diff.js";

/** This process's database, its observer and the skip gate, in one place. */
const context = await shadowFixtureContext("The document-forget suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The document whose departure is the fact under measurement. */
const LEAVING: DocumentWrite = { label: "leaving", nodes: [node("Gamma")] };

/** A document that asserts NOTHING: the population the attribution grain could never reach. */
const EMPTY_SOURCE: DocumentWrite = { label: "empty-leaving" };

/** Fold one payload list from the empty state, numbering each stream in argument order. */
function fold(payloads: readonly KgEventPayload[]): KgGraphState {
  return payloads
    .map((payload, index) => fixtureEvent(payload, index + 1))
    .reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/** The Stack's only document row, with its mark, read off the table rather than inferred. */
async function onlyDocument(stackId: string): Promise<DocumentMark> {
  const rows = await documentMarks(context.url, stackId);
  const row = rows[0];
  if (row === undefined) throw new Error("the Stack holds no document row");
  return row;
}

/** Forget one source the way production does, in one transaction. */
function forget(stackId: string, source: string): Promise<void> {
  return inTransaction(context.url, (tx) => forgetDocumentRows(tx, stackId, source));
}

/** The event types one forget appended, sorted: order is the planner's business, not the fact. */
function appendedKinds(
  events: readonly { readonly eventType: string }[],
  from: number,
): readonly string[] {
  return events.slice(from).map((event) => event.eventType).sort();
}

/**
 * The facts one forget appended, and the ONE document-level one among them.
 *
 * @param stackId - The Stack the forget ran in.
 * @param documentId - The document the forget was about.
 * @param from - How many events the log held before the forget.
 */
async function expectStatedDeparture(
  stackId: string,
  documentId: string,
  from: number,
): Promise<void> {
  const events = await readKgLog(context.url, stackId);
  // The closure's own facts, and ONE document-level one: the document is not stated per
  // attribution, because the fact is not about an attribution.
  expect(appendedKinds(events, from)).toEqual([
    "DocumentDetached",
    "DocumentForgotten",
    "NodeRetired",
  ]);
  const stated = events.filter((event) => event.eventType === "DocumentForgotten");
  expect(stated).toHaveLength(1);
  expect(stated[0]?.payload).toEqual({ eventType: "DocumentForgotten", documentId });
  expect([...(await foldedLog(context.url, stackId)).forgottenDocuments]).toEqual([documentId]);
}

/**
 * The whole log a forget of a document that supported NOTHING states: one fact, at its own grain.
 *
 * @param stackId - The Stack the forget ran in.
 * @param documentId - The document the forget was about.
 */
async function expectOnlyTheDeparture(stackId: string, documentId: string): Promise<void> {
  const events = await readKgLog(context.url, stackId);
  expect(events.map((event) => event.eventType)).toEqual(["DocumentForgotten"]);
  expect(events[0]?.payload).toMatchObject({ documentId });
  expect([...(await foldedLog(context.url, stackId)).forgottenDocuments]).toEqual([documentId]);
}

/**
 * The mark moved with the fact: the row carries the instant and the log carries the document.
 *
 * @param stackId - The Stack the forget ran in.
 * @param documentId - The document the forget was about.
 */
async function expectMarkMoved(stackId: string, documentId: string): Promise<void> {
  const mark = await onlyDocument(stackId);
  expect(mark.id).toBe(documentId);
  expect(mark.forgotten).toBe(true);
}

/**
 * The departure the fold cases share, typed through the BARREL a consumer sees.
 *
 * Typed rather than inferred on purpose: `DocumentForgottenPayload` is part of the package's public
 * vocabulary, and a payload type nothing names is a payload type nobody has checked is exported.
 */
const DEPARTURE: DocumentForgottenPayload = forgottenDocument({ documentId: "doc-first" });

describe("the document-level fact, as the fold reads it", () => {
  it("names the DOCUMENT, and leaves the attribution it may have closed alone", () => {
    const state = fold([declaredNode({}), DEPARTURE]);
    // The document left; the subject it supported did not.
    expect([...state.forgottenDocuments]).toEqual(["doc-first"]);
    const alpha = state.nodes.get("alpha");
    expect([...(alpha?.documents ?? [])]).toEqual(["doc-first"]);
    expect([...(alpha?.detached ?? [])]).toEqual([]);
  });

  it("is idempotent: the same document forgotten twice is one fact", () => {
    const state = fold([declaredNode({}), DEPARTURE, DEPARTURE]);
    expect([...state.forgottenDocuments]).toEqual(["doc-first"]);
  });

  it("is RE-OPENED by a document that is a source again (S21e's revival, one level up)", () => {
    const state = fold([declaredNode({}), DEPARTURE, attachedNode({ documentId: "doc-first" })]);
    expect([...state.forgottenDocuments]).toEqual([]);
  });

  it("rides the document's OWN stream, derived by the one shared encoder", () => {
    // The shared contract declares two stream kinds, and this feature may not add a third
    // (S15/S20e), so the document's history takes the node axis under an identity that is not a
    // node's: the `document:` prefix is what stops a document id from ever sharing a stream with an
    // entity whose name happens to spell the same uuid.
    expect(streamOf(forgottenDocument({ documentId: "doc-1" }))).toEqual({
      streamKind: "node",
      streamKey: nodeStreamKey("document:doc-1"),
    });
  });
});

describe("the writer that marks a document is the writer that states it", () => {
  it.skipIf(skipped)(
    "a forget states ONE document-level fact beside every closure, and marks the row (S23)",
    async () => {
      const stackId = await driver.newStack();
      const written = await driver.writeDocument(stackId, LEAVING);
      const before = await readKgLog(context.url, stackId);
      expect(before.length).toBeGreaterThan(0);
      expect(await onlyDocument(stackId)).toEqual({ id: written.documentId, forgotten: false });

      await forget(stackId, documentSourceOf(stackId, LEAVING.label));

      await expectStatedDeparture(stackId, written.documentId, before.length);
      await expectMarkMoved(stackId, written.documentId);
    },
  );

  it.skipIf(skipped)(
    "a document that supported NOTHING still states it: the fact no longer needs an attribution (S23)",
    async () => {
      const stackId = await driver.newStack();
      const written = await driver.writeDocument(stackId, EMPTY_SOURCE);
      // The measured limit L29 recorded: this forget used to append ZERO events, because the fact
      // was stated once per attribution and there was none.
      expect(await readKgLog(context.url, stackId)).toHaveLength(0);

      await forget(stackId, documentSourceOf(stackId, EMPTY_SOURCE.label));

      await expectOnlyTheDeparture(stackId, written.documentId);
    },
  );

  it.skipIf(skipped)(
    "a repeated forget is a no-op in the log AND in the tables: one mark, one fact (S23)",
    async () => {
      const stackId = await driver.newStack();
      await driver.writeDocument(stackId, LEAVING);
      const source = documentSourceOf(stackId, LEAVING.label);
      await forget(stackId, source);
      const once = await onlyDocument(stackId);
      const logOnce = await readKgLog(context.url, stackId);

      await forget(stackId, source);

      expect(await onlyDocument(stackId)).toEqual(once);
      expect(await readKgLog(context.url, stackId)).toHaveLength(logOnce.length);
    },
  );
});

describe("the RETURN of a document is the flip's decision, measured rather than inherited (S24b)", () => {
  it.skipIf(skipped)(
    "an empty document re-registered RE-OPENS its row while the log still says forgotten: the gap `DocumentRestored` closes",
    async () => {
      const stackId = await driver.newStack();
      const written = await driver.writeDocument(stackId, EMPTY_SOURCE);
      const source = documentSourceOf(stackId, EMPTY_SOURCE.label);
      await forget(stackId, source);
      expect((await onlyDocument(stackId)).forgotten).toBe(true);

      // The same source comes back through the shipped path: the UPDATE `registerDocumentRow`
      // performs on the row its path addresses is the revival, and it is a FACT the log has no kind for.
      await driver.writeDocument(stackId, EMPTY_SOURCE);

      // The table says the document is a source again...
      expect((await onlyDocument(stackId))).toEqual({ id: written.documentId, forgotten: false });
      // ...and the log says it left, and says nothing else: the revival is unstated.
      expect((await readKgLog(context.url, stackId)).map((event) => event.eventType)).toEqual([
        "DocumentForgotten",
      ]);
      expect([...(await foldedLog(context.url, stackId)).forgottenDocuments]).toEqual([
        written.documentId,
      ]);

      // THE LIMIT, as a number rather than a sentence: the attribution surface has no row for a
      // document that attributed nothing, so this disagreement is compared NOWHERE by the boundary
      // and the measurement above is the only way to see it. For a document WITH attributions the
      // revival is already stated one grain up by `DocumentAttached` (the case above), which is why
      // the gap is exactly this population and not the mark itself.
      expect(
        (await documentMarks(context.url, stackId)).filter((row) => row.forgotten),
      ).toEqual([]);
    },
  );
});
