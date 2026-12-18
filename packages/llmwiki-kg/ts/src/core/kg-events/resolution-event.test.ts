/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/resolution-event.test.ts
 * @description S2 and S7: the resolution event records the pair, the decision, the reason, the
 * time and the actor; the projection derives the decided record from the log alone; and a second
 * answer for one pair is ignored rather than overwritten.
 *
 * The time is the envelope's `occurredAt`, supplied by the caller, and the actor is caller-supplied
 * and not verified — both are asserted through the public envelope and the projector, never through
 * a fold helper directly.
 */
import { nodeStreamKey } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";
import { describe, expect, it } from "vitest";

import { BLOCK_RESOLUTIONS } from "../lint/contradiction-quarantine-store.js";
import { assertArmTouched, changedSubjectOf, clockValues } from "./clock-projection.js";
import { resolutionRecorded } from "./emissions.js";
import { declaredNode } from "./fixtures.js";
import {
  canonicalJson,
  cloneKgState,
  initialKgState,
  kgEnvelope,
  kgGraphProjector,
  streamOf,
} from "./index.js";
import type { KgEventPayload } from "./index.js";
import { passOutcome } from "./pass-outcome.js";
import type {
  ResolutionDecision,
  ResolutionRecordedPayload,
} from "./vocabulary.js";
import { PRODUCED_OUTSIDE_WRITERS, UNPRODUCED_KINDS } from "./writer-inventory.js";

const STACK_ID = "00000000-0000-4000-8000-000000000000";
const OCCURRED_AT = new Date("2024-02-02T03:04:05.000Z");
const LATER_AT = new Date("2024-03-03T03:04:05.000Z");

/** One complete resolution input, with every part the rule names stated. */
function completeInput() {
  return {
    findingId: "finding-1",
    sides: [
      { rowKind: "entity" as const, rowId: "entity-1" },
      { rowKind: "relationship" as const, rowId: "relationship-1" },
    ],
    decision: "justified" as const,
    reason: "the newer source says otherwise",
    actor: "reviewer@example.test",
  };
}

/** One stored event dated by the caller's instant, on the stream the payload derives. */
function storedAt(
  payload: KgEventPayload,
  occurredAt: Date,
  streamVersion = 1,
): StoredEvent<KgEventPayload> {
  const envelope = kgEnvelope(payload, streamVersion, occurredAt);
  return {
    ...envelope,
    seq: String(streamVersion),
    stackId: STACK_ID,
    eventId: `test:${envelope.streamKey}#${String(streamVersion)}`,
    recordedAt: "2024-01-01T00:00:00.000000+00:00",
  };
}

/** Fold one stored event list from the empty state. */
function fold(events: readonly StoredEvent<KgEventPayload>[]) {
  return events.reduce(
    (state, event) => kgGraphProjector.apply(state, event),
    initialKgState(),
  );
}

describe("S2 — the resolution event records the pair, decision, reason, time and actor", () => {
  it("the builder states the four parts and the envelope carries the caller's instant", () => {
    const payload = resolutionRecorded(completeInput());
    const envelope = kgEnvelope(payload, 1, OCCURRED_AT);
    expect(payload).toEqual({ eventType: "ResolutionRecorded", ...completeInput() });
    expect(envelope.eventType).toBe("ResolutionRecorded");
    expect(envelope.occurredAt).toEqual(OCCURRED_AT);
    expect(envelope.payload).toEqual(payload);
  });

  it("the decision vocabulary admits exactly the block-answer values", () => {
    const exhaustive: Readonly<Record<ResolutionDecision, true>> = {
      justified: true,
      rejected: true,
    };
    expect(Object.keys(exhaustive)).toEqual([...BLOCK_RESOLUTIONS]);
    for (const decision of BLOCK_RESOLUTIONS) {
      expect(resolutionRecorded({ ...completeInput(), decision }).decision).toBe(decision);
    }
  });
});

describe("the builder refuses an incomplete record and changes nothing", () => {
  const cases: readonly (readonly [string, Partial<ReturnType<typeof completeInput>>, string])[] = [
    ["a blank findingId", { findingId: "   " }, "ResolutionRecorded requires a findingId"],
    ["a blank reason", { reason: "  " }, "ResolutionRecorded requires a reason"],
    ["a blank actor", { actor: "  " }, "ResolutionRecorded requires an actor"],
    [
      "more than two sides",
      {
        sides: [
          { rowKind: "entity", rowId: "entity-1" },
          { rowKind: "relationship", rowId: "relationship-1" },
          { rowKind: "relationship", rowId: "relationship-2" },
        ],
      },
      "ResolutionRecorded requires one or two sides",
    ],
    [
      "a side with a blank rowId",
      {
        sides: [
          { rowKind: "entity", rowId: "entity-1" },
          { rowKind: "relationship", rowId: " " },
        ],
      },
      "ResolutionRecorded requires a rowId on every side",
    ],
  ];

  for (const [title, overrides, message] of cases) {
    it(`refuses ${title}, naming the missing part, and leaves the input untouched`, () => {
      const input = { ...completeInput(), ...overrides };
      const before = JSON.stringify(input);
      expect(() => resolutionRecorded(input)).toThrow(message);
      expect(JSON.stringify(input)).toBe(before);
    });
  }
});

describe("S2 — the actor is stored verbatim and each fact keeps its own instant", () => {
  it("stores the actor as provided and dates two findings by their own envelope occurredAt", () => {
    const input = { ...completeInput(), decision: "rejected" as const, actor: "  Ana (unverified)  " };
    const state = fold([
      storedAt(resolutionRecorded({ ...input, findingId: "f-1" }), OCCURRED_AT, 1),
      storedAt(resolutionRecorded({ ...input, findingId: "f-2" }), LATER_AT, 1),
    ]);
    expect(state.resolutions.get("f-1")?.actor).toBe("  Ana (unverified)  ");
    expect(state.resolutions.get("f-1")?.occurredAt).toBe(OCCURRED_AT.toISOString());
    expect(state.resolutions.get("f-2")?.occurredAt).toBe(LATER_AT.toISOString());
  });
});

describe("the builder refuses zero or three sides and empty required text", () => {
  it("names the missing part and leaves the input bytes unchanged", () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [{ ...completeInput(), sides: [] }, "ResolutionRecorded requires one or two sides"],
      [
        { ...completeInput(), sides: [...completeInput().sides, completeInput().sides[0]] },
        "ResolutionRecorded requires one or two sides",
      ],
      [{ ...completeInput(), reason: "" }, "ResolutionRecorded requires a reason"],
      [{ ...completeInput(), actor: " " }, "ResolutionRecorded requires an actor"],
      [{ ...completeInput(), findingId: "" }, "ResolutionRecorded requires a findingId"],
    ];
    for (const [bad, message] of cases) {
      const before = JSON.stringify(bad);
      expect(() => resolutionRecorded(bad as never)).toThrow(message);
      expect(JSON.stringify(bad)).toBe(before);
    }
  });
});

describe("S5 — a finding that names ONE stored row resolves with one side", () => {
  it("accepts one side and folds it as the whole pair", () => {
    const sides = [{ rowKind: "entity" as const, rowId: "entity-1" }];
    const payload = resolutionRecorded({ ...completeInput(), sides });
    const state = fold([storedAt(payload, OCCURRED_AT)]);
    expect(payload.sides).toEqual(sides);
    expect(state.resolutions.get("finding-1")?.sides).toEqual(sides);
  });
});

describe("S7 — the projection derives the decided record from the log", () => {
  it("folds a resolution into the resolutions state, dated by the fact's occurredAt", () => {
    const payload = resolutionRecorded(completeInput());
    const state = fold([storedAt(payload, OCCURRED_AT)]);
    expect(state.resolutions.get("finding-1")).toEqual({
      sides: completeInput().sides,
      decision: "justified",
      reason: "the newer source says otherwise",
      actor: "reviewer@example.test",
      occurredAt: OCCURRED_AT.toISOString(),
    });
    expect(state.nodes.size).toBe(0);
    expect(state.edges.size).toBe(0);
  });

  it("is in the canonical form and survives a replay and a clone", () => {
    const payload = resolutionRecorded(completeInput());
    const events = [storedAt(payload, OCCURRED_AT)];
    const first = fold(events);
    const second = fold(events);
    expect(canonicalJson(first)).toBe(canonicalJson(second));
    expect(canonicalJson(first)).toContain('"resolutions"');
    const copy = cloneKgState(first);
    copy.resolutions.clear();
    expect(first.resolutions.has("finding-1")).toBe(true);
  });

});

describe("a second answer for one pair is ignored, not overwritten", () => {
  it("ignores a second resolution for the same pair instead of overwriting it", () => {
    const first = resolutionRecorded({ ...completeInput(), decision: "justified" });
    const second = resolutionRecorded({
      ...completeInput(),
      decision: "rejected",
      reason: "second answer",
      actor: "other-reviewer",
    });
    const state = fold([storedAt(first, OCCURRED_AT, 1), storedAt(second, LATER_AT, 2)]);
    expect(state.resolutions.size).toBe(1);
    expect(state.resolutions.get("finding-1")).toMatchObject({
      decision: "justified",
      reason: "the newer source says otherwise",
      actor: "reviewer@example.test",
      occurredAt: OCCURRED_AT.toISOString(),
    });
  });
});

describe("the new kind's wiring: stream, changed subject, class axis and inventory", () => {
  it("names no graph record: it passes S32 and moves no validity or mention clock", () => {
    const declared = storedAt(declaredNode({ identityKey: "alpha" }), OCCURRED_AT, 1);
    const before = fold([declared]);
    const state = fold([declared, storedAt(resolutionRecorded(completeInput()), LATER_AT, 1)]);
    expect(state.nodes.get("alpha")?.retired).toBe(false);
    expect(state.nodes.get("alpha")?.retiredAt).toBeUndefined();
    expect(clockValues(state)).toEqual(clockValues(before));
    expect([...state.touched]).toEqual([]);
    expect(() => assertArmTouched(state, changedSubjectOf(resolutionRecorded(completeInput())))).not.toThrow();
  });

  it("lives on a prefixed stream on the node axis and its own changed-subject arm", () => {
    const payload: ResolutionRecordedPayload = resolutionRecorded(completeInput());
    expect(streamOf(payload)).toEqual({
      streamKind: "node",
      streamKey: nodeStreamKey("resolution:finding-1"),
    });
    expect(changedSubjectOf(payload)).toEqual({ kind: "resolution" });
  });

  it("names no class axis: a resolution-only pass reports zero rejected and zero disagreements", () => {
    const outcome = passOutcome(initialKgState(), [storedAt(resolutionRecorded(completeInput()), OCCURRED_AT)]);
    expect(outcome).toEqual({ rejectedRows: 0, disagreements: 0 });
  });

  it("is produced now: out of UNPRODUCED_KINDS and named with the file that appends it", () => {
    expect(UNPRODUCED_KINDS.some((candidate) => candidate.kind === "ResolutionRecorded")).toBe(
      false,
    );
    const produced = PRODUCED_OUTSIDE_WRITERS.find(
      (candidate) => candidate.kind === "ResolutionRecorded",
    );
    expect(produced?.producer).toBe("core/lint/contradiction-quarantine-store.ts");
  });
});
