/**
 * @file packages/foundation/test/graph-events/upcast.test.ts
 * @description Upcasting, held to the two refusals and the one guarantee spec S7 states.
 *
 * ## Why a registry VALUE is exercised beside the process-wide one
 *
 * {@link SCHEMA_VERSION} is `1` today, so no upcaster can legally be registered against the
 * process-wide registry: there is no version below the current one to move FROM. The chain is
 * therefore unobservable through `applyUpcasters` until the first payload actually changes shape --
 * and an unobservable chain is exactly the part of the design a later replay would get wrong
 * first. So the module publishes {@link createUpcasterRegistry}, which takes the version it
 * upcasts TO, and the tests drive a registry to `3` without touching the constant or the
 * production registry. The process-wide functions are the same implementation with the target
 * fixed at {@link SCHEMA_VERSION}; the two tests at the end hold that binding.
 *
 * ## What "typed" means here
 *
 * A missing upcaster and an unknown event type are both conditions a replay meets on real data,
 * not programmer mistakes, so both raise {@link UpcastError} with a `reason` a caller can branch
 * on instead of matching on a message. The message is for the operator's log; the reason is the
 * contract.
 */
import { describe, expect, it } from "vitest";

import {
  SCHEMA_VERSION,
  UpcastError,
  applyUpcasters,
  createUpcasterRegistry,
  registerUpcaster,
} from "../../src/graph-events/index.js";
import type { GraphEventEnvelope } from "../../src/graph-events/index.js";

/** The event type every chain test in this file upcasts. */
const PAGE_CREATED = "wiki.page.created";

/** An event written at `schemaVersion`, with the envelope fields a replay must preserve. */
function eventAt(
  schemaVersion: number,
  eventType: string = PAGE_CREATED,
): GraphEventEnvelope<Record<string, unknown>> {
  return {
    graphKind: "wiki",
    streamKind: "node",
    streamKey: "ada lovelace",
    streamVersion: 1,
    eventType,
    schemaVersion,
    jobId: "job-1",
    payload: { title: "ada" },
    metadata: { jobId: "job-1", documentId: "doc-1", model: "test", sourceHash: "abc" },
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

/** Run `fn` and return the error it threw, so a test can read its typed reason. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw, and it returned instead");
}

describe("UpcasterRegistry: the chain", () => {
  it("reaches the target version one upcaster at a time", () => {
    const registry = createUpcasterRegistry(3);
    registry.register(PAGE_CREATED, 1, (payload) => ({ ...asRecord(payload), title: "ADA" }));
    registry.register(PAGE_CREATED, 2, (payload) => ({ ...asRecord(payload), titled: true }));

    const upcasted = registry.apply(eventAt(1));

    expect(upcasted.schemaVersion).toBe(3);
    expect(upcasted.payload).toEqual({ title: "ADA", titled: true });
    expect(upcasted.metadata).toEqual(eventAt(1).metadata);
    expect(upcasted.occurredAt).toEqual(eventAt(1).occurredAt);
  });

  it("returns an event already at the target version untouched", () => {
    const registry = createUpcasterRegistry(3);
    const current = eventAt(3);

    expect(registry.apply(current)).toEqual(current);
  });

  it("preserves the payload a single-step upcaster leaves alone", () => {
    const registry = createUpcasterRegistry(2);
    registry.register(PAGE_CREATED, 1, (payload) => payload);

    expect(registry.apply(eventAt(1)).payload).toEqual({ title: "ada" });
  });
});

describe("UpcasterRegistry: the refusals", () => {
  it("raises a typed error for an event type nobody registered", () => {
    const registry = createUpcasterRegistry(3);

    const error = thrownBy(() => registry.apply(eventAt(1, "kg.entity.created")));

    expect(error).toBeInstanceOf(UpcastError);
    expect((error as UpcastError).reason).toBe("unknown-event-type");
    expect((error as UpcastError).eventType).toBe("kg.entity.created");
  });

  it("names the version whose upcaster is missing", () => {
    const registry = createUpcasterRegistry(3);
    registry.register(PAGE_CREATED, 1, (payload) => payload);

    const error = thrownBy(() => registry.apply(eventAt(1)));

    expect(error).toBeInstanceOf(UpcastError);
    expect((error as UpcastError).reason).toBe("missing-upcaster");
    expect((error as UpcastError).fromVersion).toBe(2);
  });

  it("refuses an event written by a newer schema than it understands", () => {
    const registry = createUpcasterRegistry(2);

    const error = thrownBy(() => registry.apply(eventAt(3)));

    expect(error).toBeInstanceOf(UpcastError);
    expect((error as UpcastError).reason).toBe("unreadable-schema-version");
  });
});

describe("UpcasterRegistry: registration", () => {
  it("refuses an upcaster registered at or above the target version", () => {
    const registry = createUpcasterRegistry(2);

    expect(() => registry.register(PAGE_CREATED, 2, (payload) => payload)).toThrow(RangeError);
    expect(() => registry.register(PAGE_CREATED, 0, (payload) => payload)).toThrow(RangeError);
  });

  it("refuses a second upcaster for the same type and version", () => {
    const registry = createUpcasterRegistry(3);
    registry.register(PAGE_CREATED, 1, (payload) => payload);

    expect(() => registry.register(PAGE_CREATED, 1, (payload) => payload)).toThrow(
      /already registered/u,
    );
  });
});

describe("the process-wide upcast registry", () => {
  it("is anchored at SCHEMA_VERSION and passes a current event through", () => {
    expect(SCHEMA_VERSION).toBe(1);

    const current = eventAt(SCHEMA_VERSION);

    expect(applyUpcasters(current)).toEqual(current);
  });

  it("accepts no upcaster while SCHEMA_VERSION is the first version", () => {
    expect(() => registerUpcaster("wiki.page.probe", SCHEMA_VERSION, (payload) => payload)).toThrow(
      RangeError,
    );
  });
});

/** The payload of an event as a plain record, so an upcaster can spread it. */
function asRecord(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : {};
}
