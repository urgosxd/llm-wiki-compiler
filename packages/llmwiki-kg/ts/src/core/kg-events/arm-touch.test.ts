/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/arm-touch.test.ts
 * @description S32's cross-check: a fold arm may WRITE only the record its payload names, and the fold
 * records every write's identity so the rule is checked at O(1) per write instead of by rendering the world.
 *
 * ## Why the cross-check came back
 *
 * The copy-free fold (S30) replaced the whole-projection comparison that used to double as a cross-check, and
 * that left one gap worth naming rather than accepting: an arm that changed a NEIGHBOURING record would pass
 * every pin. Read-only, that is a gap in a test. Under the flip the fold becomes the writer, and the same
 * defect writes a fact onto the wrong row — against in-place mutation, into the snapshot rather than into a
 * discarded copy, which is the worst failure this feature can produce.
 *
 * So each record write records its identity (`withNode` / `withEdge` → `state.touched`), and the projector
 * asserts the recorded set is a subset of the payload's target after every arm. These cases pin both halves:
 * the rule holds on the corpus (the arms write what they say), and it BITES when an arm touches a neighbour —
 * the mutant that living data cannot supply, constructed here.
 */
import { expect, it } from "vitest";

import { assertArmTouched, changedSubjectOf } from "./clock-projection.js";
import { declaredNode, fixtureEvent, forgottenDocument } from "./fixtures.js";
import { declareNode, forgetDocument } from "./folds.js";
import { initialKgState, withNode } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";
import type { KgNodeState } from "./state.js";
import { kgGraphProjector } from "./projector.js";

/** The declaration these cases fold: one node, named `alpha`. */
const DECLARED = declaredNode({ identityKey: "alpha", name: "Alpha" });

/** A neighbour declaration, on another identity, which no fact about `alpha` may write. */
const NEIGHBOUR = declaredNode({ identityKey: "beta", name: "Beta" });

/**
 * The record one declaration folds to, so a neighbour can be written without inventing a record by hand.
 *
 * @param payload - The declaration to fold first.
 * @param identityKey - The node to read back.
 * @returns The record the fold holds for it.
 */
function recordOf(payload: KgEventPayload, identityKey: string): KgNodeState {
  const state = kgGraphProjector.apply(initialKgState(), fixtureEvent(payload, 1));
  const record = state.nodes.get(identityKey);
  if (record === undefined) throw new Error(`the fold holds no node "${identityKey}"`);
  return record;
}

it("an arm records the identity it wrote, and the projector clears the witness after the event", () => {
  const state = initialKgState();
  // The arm itself, measured: one write, one identity in the witness.
  declareNode(state, DECLARED);
  expect([...state.touched]).toEqual(["node:alpha"]);

  // And the fold that runs it leaves the witness EMPTY, because it is per-event telemetry: a caller must
  // never find a previous event's writes in it.
  const folded = kgGraphProjector.apply(initialKgState(), fixtureEvent(DECLARED, 1));
  expect([...folded.touched]).toEqual([]);
});

it("a neighbour write REDS the cross-check, naming BOTH identities", () => {
  const state = initialKgState();
  declareNode(state, DECLARED);
  // The mutant living data cannot supply: an arm that also writes a record it does not name.
  withNode(state, recordOf(NEIGHBOUR, "beta"));

  expect(() => assertArmTouched(state, changedSubjectOf(DECLARED))).toThrow(
    'the fold arm touched "node:alpha", "node:beta" where its event names "node:alpha": an arm may ' +
      "write only the record its payload names (S32)",
  );
});

it("a document-level fact may write NO record, and reds if it writes one", () => {
  const forget = forgottenDocument({ documentId: "document-under-test" });
  const state = initialKgState();
  // The fact dates no record: an empty witness is the passing answer, not a missing one.
  forgetDocument(state, forget);
  expect([...state.touched]).toEqual([]);
  expect(() => assertArmTouched(state, changedSubjectOf(forget))).not.toThrow();

  // And the same event, with an arm that wrote something, is refused — with no target to blame but the
  // identity it actually wrote.
  withNode(state, recordOf(NEIGHBOUR, "beta"));
  expect(() => assertArmTouched(state, changedSubjectOf(forget))).toThrow(
    'the fold arm touched "node:beta" where its event names no record (a document-level fact)',
  );
});

it("the fold's own arms pass the cross-check on a real sequence, NEIGHBOUR PRESENT", () => {
  // The rule as the projector applies it, over arms that write, with a second node in the projection: the
  // witness is checked after each arm, so a throw here is an arm that disagrees with its payload — and a
  // neighbour to tempt it is what a corpus that only ever retires its last node would not supply.
  const state = kgGraphProjector.apply(initialKgState(), fixtureEvent(NEIGHBOUR, 1));
  const events = [
    fixtureEvent(DECLARED, 1),
    fixtureEvent({ eventType: "NodeRenamed", identityKey: "alpha", name: "Alpha Renamed" }, 2),
    fixtureEvent({ eventType: "NodeRetired", identityKey: "alpha" }, 3),
  ];
  const folded = events.reduce((held, event) => kgGraphProjector.apply(held, event), state);
  expect(folded.nodes.get("alpha")?.name).toBe("Alpha Renamed");
  expect([...folded.touched]).toEqual([]);
});
