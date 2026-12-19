/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/retirement-ground.test.ts
 * @description T2, S2 and S4: `EdgeRetired` records a caller-supplied, log-only `reason` and
 * `actor`, and the fold and the projection stay readable over historical records that carry
 * neither — absence stays absent and nothing is invented.
 *
 * ## Why the historical record is spelled as a literal
 *
 * A historical `EdgeRetired` row in the log was written before the ground existed, so the case
 * builds that payload by hand instead of going through the builder: the builder refuses an absent
 * ground by design, and a fixture that healed the hole would prove the opposite of what S4 asks.
 */
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { bindCallerStack } from "../stack_resolver.js";
import { columnsOf } from "./column-policy.js";
import { createKgEmitter } from "./emitter.js";
import { declaredEdge, fixtureEvent, sequenceEvents } from "./fixtures.js";
import { canonicalJson, initialKgState, kgGraphProjector, streamOf } from "./index.js";
import type { KgGraphState } from "./index.js";
import { projectStack } from "./live-projection.js";
import { edge, inTransaction, node, shadowFixtureContext } from "./shadow-emission-harness.js";
import type { EdgeClaim, EdgeRetiredPayload } from "./vocabulary.js";

/** This process's database, and the skip gate every database-backed case shares. */
const context = await shadowFixtureContext(
  "The retirement-ground suite needs a Postgres database.",
);
const { skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

const RETIRED_AT = new Date("2024-05-06T07:08:09.000Z");

/** One five-part identity, with no force stated. */
const CLAIM: EdgeClaim = {
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: null,
  modality: null,
};

/** The ground a caller states today. */
const GROUND = { reason: "the source alone supported this edge", actor: "reviewer@example.test" };

/** The retirement a log written BEFORE the ground existed carries: no `reason`, no `actor`. */
const HISTORICAL: EdgeRetiredPayload = { eventType: "EdgeRetired", ...CLAIM };

/** The retirement a caller states today: the same claim plus the ground. */
const GROUNDED: EdgeRetiredPayload = { eventType: "EdgeRetired", ...CLAIM, ...GROUND };

/** Fold a list of stored events from the empty state, the way a rebuild reads one log. */
function foldSequence(events: readonly ReturnType<typeof fixtureEvent>[]): KgGraphState {
  let state = initialKgState();
  for (const event of events) state = kgGraphProjector.apply(state, event);
  return state;
}

/** One stored event on the edge stream, at the version the case states. */
function edgeEventAt(payload: EdgeRetiredPayload, version: number): ReturnType<typeof fixtureEvent> {
  return fixtureEvent(payload, version);
}

describe("S4 — a historical EdgeRetired without reason or actor still folds", () => {
  it("closes validity and dates retiredAt from the envelope, with no ground invented", () => {
    const events = [...sequenceEvents([declaredEdge({})]), edgeEventAt(HISTORICAL, 2)];
    const edgeState = foldSequence(events).edges.get(streamOf(HISTORICAL).streamKey);
    expect(edgeState?.retired).toBe(true);
    expect(edgeState?.retiredAt).toBe(events[1]?.occurredAt.toISOString());
    expect(edgeState?.reason).toBeNull();
    expect(Object.keys(edgeState ?? {})).not.toContain("retiredReason");
  });

  it("keeps the ground log-only: both logs fold to the same canonical bytes", () => {
    const grounded = foldSequence([...sequenceEvents([declaredEdge({})]), edgeEventAt(GROUNDED, 2)]);
    const bare = foldSequence([...sequenceEvents([declaredEdge({})]), edgeEventAt(HISTORICAL, 2)]);
    expect(canonicalJson(grounded)).toBe(canonicalJson(bare));
    expect(canonicalJson(grounded)).not.toContain(GROUND.actor);
    expect(canonicalJson(grounded)).not.toContain(GROUND.reason);
  });

  it("adds no column to ontology_relationships for the ground", () => {
    const columns = columnsOf("ontology_relationships").map((entry) => entry.column);
    expect(columns).toContain("retired_at");
    expect(columns).not.toContain("retired_reason");
    expect(columns).not.toContain("retired_actor");
  });
});

/** One relationship row of one Stack: its id and its validity mark. */
type RetiredRow = {
  readonly id: string;
  readonly retired_at: string | null;
};

/** The one relationship row of one Stack, read back from the table. */
async function rowOf(stackId: string): Promise<RetiredRow | undefined> {
  return await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const rows = await tx.execute<RetiredRow>(sql`
      select r.id, r.retired_at from ontology_relationships r where r.stack_id = ${stackId}`);
    return rows[0];
  });
}

/** Every stored `EdgeRetired` payload of one Stack, in log order. */
async function retiredPayloads(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const rows = await tx.execute<{ payload: Record<string, unknown> }>(sql`
      select payload from public.graph_events
      where stack_id = ${stackId} and event_type = 'EdgeRetired' order by seq`);
    return rows.map((row) => row.payload);
  });
}

/** Seed one live edge through the shipped consolidation path and append one retirement to it. */
async function retiredStack(
  slug: string,
  payload: EdgeRetiredPayload,
): Promise<{ readonly row: RetiredRow; readonly payloads: readonly Record<string, unknown>[] }> {
  const stackId = await context.driver.newStack();
  const nodes = [node("Alpha"), node("Beta")];
  await context.driver.writeDocument(stackId, {
    label: `ground-${slug}`,
    edges: [edge("Alpha", "Beta", "RELATES_TO")],
    nodes,
  });
  const before = await rowOf(stackId);
  if (before === undefined) throw new Error(`the fixture "${slug}" wrote no relationship`);
  await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    await createKgEmitter(tx, stackId, { clock: () => RETIRED_AT }).emit(payload);
    await projectStack(tx, stackId);
  });
  const after = await rowOf(stackId);
  if (after === undefined) throw new Error(`the fixture "${slug}" lost its relationship`);
  return { row: after, payloads: await retiredPayloads(stackId) };
}

describe("S4 — a historical record without the ground projects retired_at too", () => {
  it.skipIf(skipped)(
    "projects retired_at from the event and leaves the stored payload without reason or actor",
    async () => {
      const { row, payloads } = await retiredStack("retire-ground-legacy", HISTORICAL);
      expect(new Date(String(row.retired_at)).toISOString()).toBe(RETIRED_AT.toISOString());
      expect(Object.keys(payloads[0] ?? {}).sort()).toEqual(
        ["eventType", "from", "modality", "polarity", "to", "type"].sort(),
      );
    },
  );

  it.skipIf(skipped)("projects retired_at identically for a grounded event", async () => {
    const { row, payloads } = await retiredStack("retire-ground-new", GROUNDED);
    expect(new Date(String(row.retired_at)).toISOString()).toBe(RETIRED_AT.toISOString());
    expect([payloads[0]?.["reason"], payloads[0]?.["actor"]]).toEqual([
      GROUND.reason,
      GROUND.actor,
    ]);
  });
});
