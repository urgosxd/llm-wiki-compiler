/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/projector-replay.test.ts
 * @description S7's second acceptance criterion, measured on the fold: replaying the same log twice
 * produces the same projection, byte for byte, and a replay resumed from partway lands on the same
 * state a single pass does.
 *
 * ## Why "byte-identical" needs a serializer this file trusts
 *
 * `JSON.stringify` of a `Map` is `{}`, and of a `Set` it is `{}` too, so the obvious comparison
 * would be blind to every node, every edge and every attribution the state holds. Canonical
 * serialization therefore has to be written deliberately — a fixed key order, entries sorted, every
 * `Set` and `Map` expanded and sorted — and it lives in `canonical.ts` rather than here, because the
 * same discipline is what a checkpoint's comparison will need.
 *
 * ## Why the second criterion is stronger than the first
 *
 * The first criterion compares the projection with the live tables, which a projector that READ the
 * tables could pass while being unrebuildable. The second one asks whether the projection depends on
 * anything but the log: if a step read the clock, an environment variable or a stored row, the
 * second pass would differ from the first. A green run here is the measurable form of "this fold is
 * pure", and it is why `apply(state, event)` has no parameter that could carry a database.
 *
 * ## Why there is no "unknown event type" test
 *
 * The payload is a CLOSED union of the nine types S3 names, and the `streamKey` an event's envelope
 * carries is DERIVED from that payload (`streams.ts`). An event type from a schema version ahead of
 * this build cannot be given an envelope here at all: it is upcast into this vocabulary before a
 * replay reaches the fold, and `@repo/foundation/graph-events`' upcast registry is where that
 * refusal is typed. Inventing a cast to test a shape the contract cannot produce would have pinned
 * a fiction.
 */
import type { StoredEvent } from "@repo/foundation/graph-events";
import { describe, expect, it } from "vitest";

import { casesFor } from "../kg-merge-rule-cases.js";
import type { MergeRuleCase } from "../kg-merge-rule-cases.js";
import { eventsFor } from "./case-events.js";
import { declaredEdge, declaredNode, corroboratedEdge, corroboratedNode, fixtureEvent, sequenceEvents } from "./fixtures.js";
import { canonicalJson, cloneKgState, initialKgState, kgGraphProjector } from "./index.js";
import type { KgEventPayload, KgGraphState } from "./index.js";

/** Fold a stored-event list onto a state the caller already produced. */
function foldInto(
  state: KgGraphState,
  events: readonly StoredEvent<KgEventPayload>[],
): KgGraphState {
  return events.reduce((accumulated, event) => kgGraphProjector.apply(accumulated, event), state);
}

/** Fold a case's log once, from the empty state. */
function replay(ruleCase: MergeRuleCase): KgGraphState {
  return foldInto(initialKgState(), eventsFor(ruleCase));
}

describe("replay determinism (S7, second criterion)", () => {
  for (const ruleCase of [...casesFor("node"), ...casesFor("edge")]) {
    it(`${ruleCase.rule} — ${ruleCase.title}`, () => {
      const first = replay(ruleCase);
      const second = replay(ruleCase);
      // NOT `toEqual`: the claim is that the two projections are the same BYTES, which is what a
      // checkpoint comparison can be built on. A deep-equal on Maps would accept two states whose
      // canonical forms differ.
      expect(canonicalJson(second)).toBe(canonicalJson(first));
      // And a real fold, not two empty states agreeing with each other.
      expect(canonicalJson(first)).not.toBe(canonicalJson(initialKgState()));
    });

    it(`${ruleCase.rule} — ${ruleCase.title}: a replay resumed from partway lands on the same state`, () => {
      const events = eventsFor(ruleCase);
      const cut = Math.floor(events.length / 2);
      const resumed = foldInto(foldInto(initialKgState(), events.slice(0, cut)), events.slice(cut));
      expect(canonicalJson(resumed)).toBe(canonicalJson(replay(ruleCase)));
    });

    it(`${ruleCase.rule} — ${ruleCase.title}: re-delivering the whole log changes nothing`, () => {
      const events = eventsFor(ruleCase);
      const once = replay(ruleCase);
      expect(canonicalJson(foldInto(once, events))).toBe(canonicalJson(once));
    });
  }

  it("two folds of one log are identical structurally as well as byte-wise", () => {
    // The byte claim is strong, but it would also be satisfied by a serializer that dropped the
    // fields both runs shared. This one asserts the state itself, on a log that touches every rule.
    const log = sequenceEvents([
      declaredNode({ confidence: 0.7 }),
      corroboratedNode({ description: "a longer description", documentId: "doc-second" }),
      declaredEdge({ confidence: 0.3, description: "first words" }),
      corroboratedEdge({ confidence: 0.9, description: "stronger words" }),
    ]);
    expect(foldInto(initialKgState(), log)).toEqual(foldInto(initialKgState(), log));
  });
});

describe("idempotence per stream version", () => {
  const declared = fixtureEvent(declaredNode({ confidence: 0.7 }), 1);

  it("the same event applied twice changes nothing", () => {
    const once = kgGraphProjector.apply(initialKgState(), declared);
    const twice = kgGraphProjector.apply(once, declared);
    expect(canonicalJson(twice)).toBe(canonicalJson(once));
    // The fold does not merely produce an equal state: it returns the SAME object.
    expect(twice).toBe(once);
  });

  it("an OLDER event of a stream already applied is ignored too", () => {
    // A resumed rebuild can start from a cursor that predates events this process has seen.
    const later = fixtureEvent(corroboratedNode({ documentId: "doc-second" }), 2);
    const newer = fixtureEvent(corroboratedNode({ documentId: "doc-third" }), 3);
    const state = foldInto(initialKgState(), [declared, newer]);
    expect(canonicalJson(foldInto(state, [later]))).toBe(canonicalJson(state));
  });

  it("the projector reports the name a checkpoint is keyed on, and it does not drift", () => {
    expect(kgGraphProjector.name).toBe("kg-graph");
  });

  it("a fresh state comes from a factory, not a shared object", () => {
    const state = kgGraphProjector.initialState();
    kgGraphProjector.apply(state, declared);
    expect(kgGraphProjector.initialState().nodes.size).toBe(0);
  });
});

describe("state ownership (S30)", () => {
  it("the fold MUTATES the state it is handed, and a clone is what keeps a snapshot", () => {
    const state = kgGraphProjector.apply(
      initialKgState(),
      fixtureEvent(declaredNode({ confidence: 0.7 }), 1),
    );
    const snapshot = canonicalJson(state);

    // The ownership rule, measured: folding into the state writes into it. That is the trade the linear
    // fold makes — a copy per event was O(N²) across a log (4,535 ms at 1,006 events) — and it is stated
    // rather than discovered, because a caller that needs the before must ask for it.
    const owned = kgGraphProjector.apply(
      state,
      fixtureEvent(corroboratedNode({ documentId: "doc-second" }), 2),
    );
    // The COLLECTIONS are shared and written in place: that is what the fold owns, and it is the reason a
    // log folds in linear time. (The wrapper object is a fresh 4-field value per event; nothing copies a map.)
    expect(owned.nodes).toBe(state.nodes);
    expect(owned.edges).toBe(state.edges);
    expect(canonicalJson(state)).not.toBe(snapshot);

    // And the snapshot a checkpoint comparison needs is one `cloneKgState` away: the clone folds to the
    // same bytes as the original, and folding the original further leaves the clone untouched.
    const kept = cloneKgState(state);
    const keptBytes = canonicalJson(kept);
    expect(keptBytes).toBe(canonicalJson(state));
    kgGraphProjector.apply(state, fixtureEvent(corroboratedNode({ documentId: "doc-third" }), 3));
    // The clone is untouched by the fold that ran on the original: one copy bought the whole guarantee.
    expect(canonicalJson(kept)).toBe(keptBytes);
    expect(canonicalJson(kept)).not.toBe(canonicalJson(state));
  });
});
