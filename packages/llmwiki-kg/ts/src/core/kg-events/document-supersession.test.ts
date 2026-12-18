/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/document-supersession.test.ts
 * @description S12 parts 1, 2 and the inventory accounting: `DocumentSuperseded` is the nineteenth
 * `KgEventPayload` member; it states which document row a caller superseded, the opaque reference
 * that replaces it, the caller-supplied reason and actor (PROVIDED, NOT VERIFIED — a LIMIT) and
 * nothing about time, because the instant is the envelope's `occurredAt`.
 *
 * Everything is asserted through the public surface — the builder, the envelope, the projector, the
 * canonical form and the inventory constants — so no internal storage is read. The fold is ONE-WAY:
 * a document already marked is ignored rather than overwritten, exactly as a recorded resolution is.
 */
import { nodeStreamKey } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";
import { describe, expect, it } from "vitest";

import { changedSubjectOf } from "./clock-projection.js";
import { documentSupersession } from "./emissions.js";
import { KG_EVENT_SAMPLES, sequenceEvents } from "./fixtures.js";
import {
  canonicalJson,
  cloneKgState,
  initialKgState,
  keyedGraphOf,
  kgEnvelope,
  kgGraphProjector,
  streamOf,
} from "./index.js";
import type { KgEventPayload } from "./index.js";
import { passOutcome } from "./pass-outcome.js";
import type { KgGraphState } from "./state.js";
import type { DocumentSupersededPayload } from "./vocabulary.js";
import {
  INVENTORIED_KINDS,
  PRODUCED_OUTSIDE_WRITERS,
  UNPRODUCED_KINDS,
  WRITER_INVENTORY,
} from "./writer-inventory.js";
import { productionWriters } from "./writer-scan.js";

const STACK_ID = "00000000-0000-4000-8000-000000000000";
const DOCUMENT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_DOCUMENT = "22222222-2222-4222-8222-222222222222";
const FIRST_AT = new Date("2024-05-06T07:08:09.000Z");
const SECOND_AT = new Date("2024-06-07T08:09:10.000Z");
const RECORDED_AT = "2024-01-01T00:00:00.000000+00:00";

/** One complete supersession input, every part the rule names stated. */
function completeInput() {
  return {
    documentId: DOCUMENT_ID,
    supersededBy: "source:corrected-version-v2",
    reason: "the corrected source restates the paragraph",
    actor: "ana@example.test",
  };
}

/** One stored event on one stream, dated by the instant the caller states. */
function dated(payload: KgEventPayload, version: number, at: Date): StoredEvent<KgEventPayload> {
  const envelope = kgEnvelope(payload, version, at);
  return {
    ...envelope,
    seq: String(version),
    stackId: STACK_ID,
    eventId: `document-supersession:${envelope.streamKey}#${String(version)}`,
    recordedAt: RECORDED_AT,
  };
}

/** Fold a list of stored events from the empty projection. */
function fold(events: readonly StoredEvent<KgEventPayload>[]): KgGraphState {
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/** Fold one supersession of the fixture document, at the instant stated. */
function foldedMark(at: Date, overrides: Partial<ReturnType<typeof completeInput>> = {}) {
  const payload = documentSupersession({ ...completeInput(), ...overrides });
  return { state: fold([dated(payload, 1, at)]), payload };
}

describe("S12 part 1 — the event states the document, the reference, the reason and the actor", () => {
  it("carries the four parts and no time field of its own", () => {
    const payload = documentSupersession(completeInput());
    expect(payload).toEqual({ eventType: "DocumentSuperseded", ...completeInput() });
    expect(Object.keys(payload).sort()).toEqual([
      "actor",
      "documentId",
      "eventType",
      "reason",
      "supersededBy",
    ]);
  });

  it("takes the time from the envelope's occurredAt, with no schema bump", () => {
    const envelope = kgEnvelope(documentSupersession(completeInput()), 1, FIRST_AT);
    expect(envelope.eventType).toBe("DocumentSuperseded");
    expect(envelope.occurredAt).toEqual(FIRST_AT);
    expect(envelope.schemaVersion).toBe(1);
  });

  it("keeps supersededBy, reason and actor VERBATIM, never trimmed", () => {
    const payload = documentSupersession({
      ...completeInput(),
      supersededBy: " ref ",
      reason: "  the why  ",
      actor: " the caller ",
    });
    expect(payload.supersededBy).toBe(" ref ");
    expect(payload.reason).toBe("  the why  ");
    expect(payload.actor).toBe(" the caller ");
  });
});

/** Every part the builder requires, in the order it checks them, blank and absent alike. */
const REFUSALS: readonly (readonly [string, Record<string, string | undefined>, string])[] = [
  ["a blank documentId", { documentId: "  " }, "DocumentSuperseded requires a documentId"],
  [
    "an absent documentId",
    { documentId: undefined },
    "DocumentSuperseded requires a documentId",
  ],
  ["a blank supersededBy", { supersededBy: "" }, "DocumentSuperseded requires a supersededBy"],
  [
    "an absent supersededBy",
    { supersededBy: undefined },
    "DocumentSuperseded requires a supersededBy",
  ],
  ["a blank reason", { reason: " " }, "DocumentSuperseded requires a reason"],
  ["an absent reason", { reason: undefined }, "DocumentSuperseded requires a reason"],
  ["a blank actor", { actor: "   " }, "DocumentSuperseded requires an actor"],
  ["an absent actor", { actor: undefined }, "DocumentSuperseded requires an actor"],
];

describe.each(REFUSALS)("the builder refuses %s, naming the part", (_name, change, message) => {
  it("throws with the exact sentence", () => {
    const input = { ...completeInput(), ...change } as unknown as ReturnType<typeof completeInput>;
    expect(() => documentSupersession(input)).toThrow(message);
  });
});

describe("the fact is about the document and about nothing else", () => {
  it("files the event on the document's own stream and names a document subject", () => {
    const payload = documentSupersession(completeInput());
    expect(streamOf(payload)).toEqual({
      streamKind: "node",
      streamKey: nodeStreamKey(`document:${DOCUMENT_ID}`),
    });
    expect(changedSubjectOf(payload)).toEqual({ kind: "document" });
  });

  it("counts for neither pass counter, because a document names no subject's class", () => {
    const events = sequenceEvents([documentSupersession(completeInput())]);
    expect(passOutcome(initialKgState(), events)).toEqual({ rejectedRows: 0, disagreements: 0 });
  });
});

describe("S12 part 2 — the fold derives the decided record and nothing else", () => {
  it("stores the reference and the event's instant, and keeps reason and actor out of it", () => {
    const { state } = foldedMark(FIRST_AT);
    const record = state.supersededDocuments.get(DOCUMENT_ID);
    expect(record).toEqual({
      supersededBy: "source:corrected-version-v2",
      supersededAt: FIRST_AT.toISOString(),
    });
    // The why and the who are log-only: the derived record carries neither.
    expect(Object.keys(record ?? {}).sort()).toEqual(["supersededAt", "supersededBy"]);
    expect(state.nodes.size).toBe(0);
    expect(state.edges.size).toBe(0);
    expect(state.forgottenDocuments.size).toBe(0);
  });

  it("is ONE-WAY: a second mark is ignored and the first reference and instant survive", () => {
    const first = documentSupersession(completeInput());
    const second = documentSupersession({ ...completeInput(), supersededBy: "source:third" });
    const state = fold([dated(first, 1, FIRST_AT), dated(second, 2, SECOND_AT)]);
    expect(state.supersededDocuments.get(DOCUMENT_ID)).toEqual({
      supersededBy: "source:corrected-version-v2",
      supersededAt: FIRST_AT.toISOString(),
    });
    expect(state.appliedVersions.get(streamOf(second).streamKey)).toBe(2);
  });

});

describe("S12 part 2 — replay determinism, the compared surface and the clone boundary", () => {
  it("stays off the compared keyed surface and reproduces byte for byte across two replays", () => {
    const events = [dated(documentSupersession(completeInput()), 1, FIRST_AT)];
    const first = fold(events);
    expect(canonicalJson(first)).toBe(canonicalJson(fold(events)));
    expect(canonicalJson(first)).toContain("supersededDocuments");
    expect(keyedGraphOf(first)).toEqual({ nodes: [], edges: [] });
  });

  it("folds into a clone without moving the state the clone was taken from", () => {
    const { state } = foldedMark(FIRST_AT);
    const copy = cloneKgState(state);
    const other = documentSupersession({ ...completeInput(), documentId: OTHER_DOCUMENT });
    kgGraphProjector.apply(copy, dated(other, 1, SECOND_AT));
    expect(state.supersededDocuments.size).toBe(1);
    expect(copy.supersededDocuments.size).toBe(2);
    expect(copy.supersededDocuments.get(OTHER_DOCUMENT)?.supersededAt).toBe(
      SECOND_AT.toISOString(),
    );
  });
});

describe("S12 — the inventory accounts for the kind without a second writer row", () => {
  it("lists it as minted in the single writer row and nowhere else", () => {
    const entry = INVENTORIED_KINDS.find((kind) => kind.kind === "DocumentSuperseded");
    expect(entry?.source).toBe("minted");
    expect(entry?.why.length).toBeGreaterThan(20);
    expect(PRODUCED_OUTSIDE_WRITERS.some((kind) => kind.kind === "DocumentSuperseded")).toBe(false);
    expect(UNPRODUCED_KINDS.some((kind) => kind.kind === "DocumentSuperseded")).toBe(false);
  });

  it("keeps ONE writer row and the single projection writer of the four tables", () => {
    expect(WRITER_INVENTORY).toHaveLength(1);
    expect(productionWriters()).toEqual(["core/kg-events/live-projection.ts"]);
    const sample: DocumentSupersededPayload = KG_EVENT_SAMPLES.DocumentSuperseded;
    expect(sample.eventType).toBe("DocumentSuperseded");
    expect(sample.documentId.length).toBeGreaterThan(0);
  });
});
