/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/supersession-event.test.ts
 * @description S11 parts 1-2: the supersession event records which claim supersedes which, with a
 * caller-supplied reason and actor (PROVIDED, NOT VERIFIED), and the fold derives the one-way mark
 * `superseded_at`/`superseded_by` onto `ontology_relationships` through the single projector.
 *
 * The time is the envelope's `occurredAt`, never a clock reading, and the mark is a mark: the row
 * survives, `superseded_reason` stays NULL because the why lives in the log, and a refused builder
 * input leaves every stored byte and the event counter unchanged.
 */
import { createHash } from "node:crypto";

import { createEventStore } from "@repo/foundation/graph-events";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { UnadmittedForceError } from "../claim-force.js";
import { bindCallerStack } from "../stack_resolver.js";
import { columnsOf, policyCounts } from "./column-policy.js";
import { edgeSupersession } from "./emissions.js";
import { declaredEdge, KG_EVENT_SAMPLES } from "./fixtures.js";
import {
  canonicalJson,
  createKgEmitter,
  initialKgState,
  kgEnvelope,
  kgGraphProjector,
  streamOf,
} from "./index.js";
import type { KgEventPayload } from "./index.js";
import { projectStack } from "./live-projection.js";
import { passOutcome } from "./pass-outcome.js";
import { changedSubjectOf } from "./clock-projection.js";
import { edge, inTransaction, node, shadowFixtureContext } from "./shadow-emission-harness.js";
import type { EdgeClaim } from "./vocabulary.js";
import {
  INVENTORIED_KINDS,
  PRODUCED_OUTSIDE_WRITERS,
  UNPRODUCED_KINDS,
} from "./writer-inventory.js";

/** This process's database, and the skip gate every database-backed case shares. */
const context = await shadowFixtureContext(
  "The supersession event suite needs a Postgres database.",
);
const { skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

const STACK_ID = "00000000-0000-4000-8000-000000000000";
const OCCURRED_AT = new Date("2024-04-05T06:07:08.000Z");
const LATER_AT = new Date("2024-05-06T07:08:09.000Z");
const THIRD_AT = new Date("2024-06-07T08:09:10.000Z");

/** One five-part identity, with an admitted force. */
const BASE_CLAIM: EdgeClaim = {
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: "positive",
  modality: "asserted",
};

/** What supersedes the claim: the reference, the reason and the caller-supplied actor. */
const GROUND = {
  supersededBy: "relationship:newer",
  reason: "the newer source says otherwise",
  actor: "reviewer@example.test",
};

/** A stored event dated by the caller's instant, at the stream version the case states. */
function storedAt(
  payload: KgEventPayload,
  occurredAt: Date,
  streamVersion = 1,
): ReturnType<typeof kgEnvelope> & {
  readonly seq: string;
  readonly stackId: string;
  readonly eventId: string;
  readonly recordedAt: string;
} {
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
function fold(events: readonly ReturnType<typeof storedAt>[]) {
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/** The stream key of the fixture edge, taken from the fold's own derivation. */
function claimKeyOf(claim: EdgeClaim): string {
  return streamOf(edgeSupersession(claim, GROUND)).streamKey;
}

describe("S11 — the builder states the claim, the reference, the reason and the actor", () => {
  it("states the five-part identity and leaves an absent force null", () => {
    const claim = { ...BASE_CLAIM, polarity: null, modality: null };
    expect(edgeSupersession(claim, GROUND)).toEqual({
      eventType: "EdgeSuperseded",
      from: "alpha",
      to: "beta",
      type: "RELATES_TO",
      polarity: null,
      modality: null,
      ...GROUND,
    });
  });

  it("carries an admitted force verbatim and takes its time from the envelope", () => {
    const payload = edgeSupersession(BASE_CLAIM, GROUND);
    const envelope = kgEnvelope(payload, 1, OCCURRED_AT);
    expect(payload).toEqual({ eventType: "EdgeSuperseded", ...BASE_CLAIM, ...GROUND });
    expect(envelope.occurredAt).toEqual(OCCURRED_AT);
    expect(envelope.payload).toEqual(payload);
  });

  it("keeps inner whitespace in the reason and the actor byte for byte", () => {
    const ground = { supersededBy: "ref", reason: "  the newer  source ", actor: "  Ana (not verified) " };
    const payload = edgeSupersession(BASE_CLAIM, ground);
    expect(payload.reason).toBe(ground.reason);
    expect(payload.actor).toBe(ground.actor);
  });
});

describe("the builder refuses a blank or absent part, naming it, and changes nothing", () => {
  const cases: readonly (readonly [string, Partial<EdgeClaim>, string])[] = [
    ["a blank from", { from: "  " }, "EdgeSuperseded requires a from"],
    ["a blank to", { to: "" }, "EdgeSuperseded requires a to"],
    ["a blank type", { type: " " }, "EdgeSuperseded requires a type"],
    ["an absent from", { from: undefined as unknown as string }, "EdgeSuperseded requires a from"],
  ];

  for (const [title, overrides, message] of cases) {
    it(`refuses ${title} and leaves the input untouched`, () => {
      const claim = { ...BASE_CLAIM, ...overrides };
      const before = JSON.stringify(claim);
      expect(() => edgeSupersession(claim, GROUND)).toThrow(message);
      expect(JSON.stringify(claim)).toBe(before);
    });
  }

  const groundCases: readonly (readonly [string, Record<string, string>, string])[] = [
    ["a blank supersededBy", { supersededBy: "  " }, "EdgeSuperseded requires a supersededBy"],
    ["a blank reason", { reason: " " }, "EdgeSuperseded requires a reason"],
    ["a blank actor", { actor: " " }, "EdgeSuperseded requires an actor"],
    [
      "an absent supersededBy",
      { supersededBy: undefined as unknown as string },
      "EdgeSuperseded requires a supersededBy",
    ],
  ];

  for (const [title, overrides, message] of groundCases) {
    it(`refuses ${title} through the named builder`, () => {
      expect(() => edgeSupersession(BASE_CLAIM, { ...GROUND, ...overrides })).toThrow(message);
    });
  }

  it("refuses a half-stated or unadmitted force with UnadmittedForceError", () => {
    expect(() => edgeSupersession({ ...BASE_CLAIM, modality: null }, GROUND)).toThrow(
      UnadmittedForceError,
    );
    expect(() =>
      edgeSupersession({ ...BASE_CLAIM, polarity: "maybe" }, GROUND),
    ).toThrow(UnadmittedForceError);
  });
});

describe("S11 — the fold marks the edge one-way, dated by the envelope's occurredAt", () => {
  it("sets superseded, supersededBy and supersededAt from the fact and never from a clock", () => {
    const claim = { ...BASE_CLAIM, polarity: null, modality: null };
    const payload = edgeSupersession(claim, GROUND);
    const state = fold([
      storedAt(declaredEdge({}), OCCURRED_AT, 1),
      storedAt(payload, LATER_AT, 2),
    ]);
    const edgeState = state.edges.get(claimKeyOf(claim));
    expect(edgeState?.superseded).toBe(true);
    expect(edgeState?.supersededBy).toBe(GROUND.supersededBy);
    expect(edgeState?.supersededAt).toBe(LATER_AT.toISOString());
  });

  it("ignores a second supersession for an edge already marked", () => {
    const claim = { ...BASE_CLAIM, polarity: null, modality: null };
    const first = edgeSupersession(claim, GROUND);
    const second = edgeSupersession(claim, {
      supersededBy: "relationship:third",
      reason: "a second move",
      actor: "other@example.test",
    });
    const state = fold([
      storedAt(declaredEdge({}), OCCURRED_AT, 1),
      storedAt(first, LATER_AT, 2),
      storedAt(second, THIRD_AT, 3),
    ]);
    const edgeState = state.edges.get(claimKeyOf(claim));
    expect(edgeState?.supersededBy).toBe(GROUND.supersededBy);
    expect(edgeState?.supersededAt).toBe(LATER_AT.toISOString());
  });
});

describe("S11 — a supersession of an absent edge changes nothing and replay is byte-identical", () => {
  it("changes nothing when the state does not hold the edge", () => {
    const payload = edgeSupersession(BASE_CLAIM, GROUND);
    const state = fold([storedAt(payload, OCCURRED_AT, 1)]);
    expect(state.edges.size).toBe(0);
    expect(state.nodes.size).toBe(0);
  });

  it("replays to identical canonical bytes with the mark on the canonical edge", () => {
    const claim = { ...BASE_CLAIM, polarity: null, modality: null };
    const events = [
      storedAt(declaredEdge({}), OCCURRED_AT, 1),
      storedAt(edgeSupersession(claim, GROUND), LATER_AT, 2),
    ];
    const first = canonicalJson(fold(events));
    expect(canonicalJson(fold(events))).toBe(first);
    expect(first).toContain('"superseded":true');
    expect(first).toContain(`"supersededBy":"${GROUND.supersededBy}"`);
  });
});

describe("S11 — the new kind's wiring: stream, changed subject, class axis and inventory", () => {
  it("answers the edge stream and the edge changed-subject arm, and no class axis", () => {
    const payload = edgeSupersession(BASE_CLAIM, GROUND);
    expect(streamOf(payload).streamKind).toBe("edge");
    expect(changedSubjectOf(payload)).toEqual({ kind: "edge", key: streamOf(payload).streamKey });
    expect(passOutcome(initialKgState(), [storedAt(payload, OCCURRED_AT, 1)])).toEqual({
      rejectedRows: 0,
      disagreements: 0,
    });
  });

  it("is inventoried in the single writer row and accounted for in the closed vocabulary", () => {
    expect(INVENTORIED_KINDS.some((entry) => entry.kind === "EdgeSuperseded")).toBe(true);
    expect(PRODUCED_OUTSIDE_WRITERS.some((entry) => entry.kind === "EdgeSuperseded")).toBe(false);
    expect(UNPRODUCED_KINDS.some((entry) => entry.kind === "EdgeSuperseded")).toBe(false);
    expect(KG_EVENT_SAMPLES.EdgeSuperseded.eventType).toBe("EdgeSuperseded");
    const accounted = new Set<string>(
      [...INVENTORIED_KINDS, ...PRODUCED_OUTSIDE_WRITERS, ...UNPRODUCED_KINDS].map(
        (entry) => entry.kind,
      ),
    );
    expect(accounted).toEqual(new Set(Object.keys(KG_EVENT_SAMPLES)));
  });

  it("labels superseded_at and superseded_by folded-state and the reason ceases-to-be-stored", () => {
    const relationships = columnsOf("ontology_relationships");
    const labelOf = (column: string) =>
      relationships.find((entry) => entry.column === column)?.label;
    expect([
      labelOf("superseded_at"),
      labelOf("superseded_by"),
      labelOf("superseded_reason"),
    ]).toEqual(["folded-state", "folded-state", "ceases-to-be-stored"]);
    expect(policyCounts()).toContainEqual({ label: "ceases-to-be-stored", columns: 1 });
  });
});

/** One relationship row with the columns the mark and its neighbours live in. */
type MarkedRow = {
  readonly id: string;
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
  readonly retired_at: string | null;
  readonly from_key: string;
  readonly to_key: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
};

/** The one relationship row of one Stack, with its endpoints' identity keys. */
async function rowOf(stackId: string): Promise<MarkedRow | undefined> {
  return await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const rows = await tx.execute<MarkedRow>(sql`
      select r.id, r.superseded_at, r.superseded_by, r.superseded_reason, r.retired_at,
             f.identity_key as from_key, t.identity_key as to_key,
             r.type, r.polarity, r.modality
      from ontology_relationships r
      join ontology_entities f on f.id = r.from_entity_id
      join ontology_entities t on t.id = r.to_entity_id
      where r.stack_id = ${stackId}`);
    return rows[0];
  });
}

/** The claim one stored row states, in the five-part shape the builder takes. */
function claimOfRow(row: MarkedRow): EdgeClaim {
  return {
    from: row.from_key,
    to: row.to_key,
    type: row.type,
    polarity: row.polarity,
    modality: row.modality,
  };
}

/** A SHA-256 digest over the graph tables and the event log of one Stack. */
async function storedBytes(stackId: string): Promise<string> {
  return await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const [entities] = await tx.execute<{ rows: string }>(sql`
      select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb)::text as rows
      from ontology_entities r where r.stack_id = ${stackId}`);
    const [edges] = await tx.execute<{ rows: string }>(sql`
      select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb)::text as rows
      from ontology_relationships r where r.stack_id = ${stackId}`);
    const [events] = await tx.execute<{ rows: string }>(sql`
      select coalesce(jsonb_agg(to_jsonb(e) order by e.seq), '[]'::jsonb)::text as rows
      from public.graph_events e where e.stack_id = ${stackId}`);
    const data = `${entities?.rows ?? ""}|${edges?.rows ?? ""}|${events?.rows ?? ""}`;
    return createHash("sha256").update(data).digest("hex");
  });
}

/** Every event in one Stack's log, in log order. */
async function eventsOf(stackId: string): Promise<readonly { eventType: string }[]> {
  return await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return await createEventStore(tx).readFrom<Record<string, unknown>>(stackId, "kg", "0");
  });
}

/** Every stored EdgeSuperseded payload of one Stack, in log order. */
async function supersessionPayloads(
  stackId: string,
): Promise<readonly Record<string, unknown>[]> {
  const events = await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return await createEventStore(tx).readFrom<Record<string, unknown>>(stackId, "kg", "0");
  });
  return events
    .filter((event) => event.eventType === "EdgeSuperseded")
    .map((event) => event.payload);
}

/** Seed one live edge through the shipped consolidation path. */
async function seededEdge(slug: string): Promise<{ readonly stackId: string; readonly row: MarkedRow }> {
  const stackId = await context.driver.newStack();
  await context.driver.writeDocument(stackId, {
    label: slug,
    nodes: [node("Alpha"), node("Beta")],
    edges: [edge("Alpha", "Beta", "RELATES_TO")],
  });
  const row = await rowOf(stackId);
  if (row === undefined) throw new Error(`the fixture "${slug}" wrote no relationship`);
  return { stackId, row };
}

/** Assert the projected row still exists and carries the first supersession mark. */
function expectKeptMark(after: MarkedRow | undefined, row: MarkedRow): void {
  expect(after?.id).toBe(row.id);
  expect(new Date(String(after?.superseded_at)).toISOString()).toBe(OCCURRED_AT.toISOString());
  expect(after?.superseded_by).toBe(GROUND.supersededBy);
  expect(after?.superseded_reason).toBeNull();
}

describe("S11 — the public path keeps the first mark", () => {
  it.skipIf(skipped)(
    "ignores a second supersession, keeping the first instant and reference",
    async () => {
      const { stackId, row } = await seededEdge("supersede-twice");
      const claim = claimOfRow(row);
      const second = {
        supersededBy: "relationship:third",
        reason: "second move",
        actor: "b@example.test",
      };
      await inTransaction(context.url, async (tx) => {
        await bindCallerStack(tx, stackId, null);
        let tick = 0;
        const clock = (): Date => (tick++ === 0 ? OCCURRED_AT : LATER_AT);
        const emitter = createKgEmitter(tx, stackId, { clock });
        await emitter.emit(edgeSupersession(claim, GROUND));
        await emitter.emit(edgeSupersession(claim, second));
        await projectStack(tx, stackId);
      });
      const after = await rowOf(stackId);
      expectKeptMark(after, row);
      expect(await supersessionPayloads(stackId)).toHaveLength(2);
    },
  );
});

describe("S11 — the log keeps the supersession ground verbatim", () => {
  it.skipIf(skipped)("stores reason, actor and reference verbatim with no time field", async () => {
    const { stackId, row } = await seededEdge("supersede-verbatim");
    const ground = { supersededBy: "ref:one", reason: "  the newer  source ", actor: "  Ana (not verified) " };
    await inTransaction(context.url, async (tx) => {
      await bindCallerStack(tx, stackId, null);
      await createKgEmitter(tx, stackId, { clock: () => OCCURRED_AT }).emit(
        edgeSupersession(claimOfRow(row), ground),
      );
      await projectStack(tx, stackId);
    });
    const [payload] = await supersessionPayloads(stackId);
    expect(payload?.reason).toBe(ground.reason);
    expect(payload?.actor).toBe(ground.actor);
    expect(payload?.supersededBy).toBe(ground.supersededBy);
    expect("occurredAt" in (payload ?? {})).toBe(false);
  });
});

describe("S11 — EventStore.append plus projectStack marks the row and keeps it", () => {
  it.skipIf(skipped)(
    "exists after the write, dates superseded_at by the event, and leaves reason and retired_at null",
    async () => {
      const { stackId, row } = await seededEdge("supersede-live");
      const payload = edgeSupersession(claimOfRow(row), GROUND);
      await inTransaction(context.url, async (tx) => {
        await bindCallerStack(tx, stackId, null);
        await createKgEmitter(tx, stackId, { clock: () => OCCURRED_AT }).emit(payload);
        await projectStack(tx, stackId);
      });
      const after = await rowOf(stackId);
      expect(after).toBeDefined();
      expectKeptMark(after, row);
      expect(after?.retired_at).toBeNull();
      const written = (await eventsOf(stackId)).filter(
        (event) => event.eventType === "EdgeSuperseded",
      );
      expect(written).toHaveLength(1);
    },
  );
});

describe("S11 — a refused builder input leaves the stored state untouched", () => {
  it.skipIf(skipped)(
    "leaves the stored digest and the event counter identical",
    async () => {
      const { stackId, row } = await seededEdge("supersede-refused");
      const before = await storedBytes(stackId);
      const eventsBefore = (await eventsOf(stackId)).length;
      await expect(
        inTransaction(context.url, async (tx) => {
          await bindCallerStack(tx, stackId, null);
          await createKgEmitter(tx, stackId, { clock: () => OCCURRED_AT }).emit(
            edgeSupersession(claimOfRow(row), { ...GROUND, actor: "  " }),
          );
          await projectStack(tx, stackId);
        }),
      ).rejects.toThrow("EdgeSuperseded requires an actor");
      expect(await storedBytes(stackId)).toBe(before);
      expect((await eventsOf(stackId)).length).toBe(eventsBefore);
    },
  );
});
