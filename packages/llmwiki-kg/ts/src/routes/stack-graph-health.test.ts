/**
 * @file packages/llmwiki-kg/ts/src/routes/stack-graph-health.test.ts
 * @description `GET /domain/kg/stacks/{stackId}/graph/health` — the read-only graph health
 * report on the wire.
 *
 * ## What this suite is for
 *
 * The axis suites prove each measurement; this one proves the TRANSPORT: one envelope, the
 * scope statement in words (S6), every axis exactly once and in a fixed order (S4, and the
 * requirement that an axis cannot be silently dropped), the router's own error conventions,
 * and — the part a unit test on a function cannot reach — that the whole HTTP path writes
 * nothing (S10).
 *
 * ## Why the scope statement is pinned as a literal
 *
 * The statement is the only part of the response no figure can contradict, so it is the part
 * most likely to be quietly reworded. Comparing it with the module's own constant would be
 * comparing it with itself, so it is written out here: editing the sentence and editing this
 * string have to be the same act.
 *
 * ## Why the fingerprint case drives the ROUTE and not the axis functions
 *
 * A write can be introduced anywhere on the path — a resolver that touches `stacks`, a
 * serializer that normalizes a row on read — and a pin around the axis functions alone would
 * never see it. So the fingerprint brackets the HTTP request, over the same five tables the
 * mutation pin watches.
 *
 * ## Why each scenario is a named function
 *
 * The package caps a function at 39 lines, so the assertions live in module-level scenarios
 * and the `it` blocks stay one call each. A scenario reads as one claim, which is also what a
 * failure message should say.
 */
import type { Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { HEALTH_SCOPE_STATEMENT } from "../core/health/report.js";
import {
  HEALTH_FINGERPRINT_TABLES,
  createPopulatedStack,
  divergedTables,
  fingerprintStackTables,
} from "../core/health/health-harness.js";
import { UNKNOWN_UUID, createTestApp, state } from "./aks-harness.js";

/** The endpoint under test, spelled once so a relocation cannot leave a literal behind. */
const HEALTH_BASE = "/domain/kg/stacks";

/**
 * The scope statement, pinned VERBATIM.
 *
 * Written out rather than compared with the module's constant, because this sentence is what
 * makes the figures readable: it names the Stack, the wide graph, the one unmeasurable axis
 * and the three attribution directions it refuses to call ownership. Its absence clause names
 * the two records that DO exist (`kg_evidence`, and the `extracted_at` a re-extraction never
 * moves) before the value that does not — an extraction-time hash — because an earlier wording
 * claimed the schema recorded nothing about what fed an extraction, which it does
 * (`db/schema.sql:588-609`).
 */
const PINNED_SCOPE_STATEMENT =
  "These axes measure one Stack's graph and nothing outside it: every count is taken over " +
  "that Stack's own ontology entities and relationships. They measure the WIDE graph — " +
  "accepted and rejected rows are both counted, as GET /domain/kg/stacks/{stackId}/graph " +
  "defaults to and NOT as GET /aks/v1/export defaults to (accepted_only=true) — so every " +
  "figure here is the graph before any verdict filter, and the split between the two classes " +
  "is stated by the class-composition axes rather than applied by this report. One axis is " +
  "unmeasurable: staleness is no-verificado, because what fed an extraction IS recorded — " +
  "kg_evidence keeps the document and chunk each candidate came from, entity and relationship " +
  "alike (db/schema.sql:588-609) — while no version hash of that input is, so there is no " +
  "hash taken at extraction time to compare the document's current source_hash or the chunk's " +
  "content_hash against, and no timestamp a re-extraction advances exists either, because a " +
  "re-extraction leaves extracted_at where the first extraction put it, so the graph cannot " +
  "even say when it last looked. Attribution is stated in three directions, none of them " +
  "ownership: the structural zero counts rows that have no document column at all, the " +
  "coverage ratio counts rows whose endpoints are each backed by a document SET, and the " +
  "evidence-presence count counts the relationship rows no kg_evidence row resolved to at " +
  "all, so a zero there says every row is evidenced — presence only, never ownership, " +
  "because evidence is recorded per candidate and one row may be merged from many " +
  "candidates, so a row with evidence came from a set of documents and never from exactly " +
  "one owning document.";

/** The ten axis ids, in the order a report must carry them. */
const AXIS_ORDER = [
  "A1a-direct-attribution",
  "A1b-transitive-attribution",
  "A1c-evidence-presence",
  "A2-staleness",
  "A3-endpoint-integrity",
  "A4-class-composition/entities",
  "A4-class-composition/relationships",
  "A5-orphan-entity",
  "A6-missing-relation",
  "A7-duplicate-entity",
] as const;

/** One axis record as the wire carries it. */
interface WireAxis {
  axis: string;
  state: string;
  count: number;
  population: number;
  populationLabel?: string;
  reason?: string;
  items: Array<{ id: string; detail: string }>;
}

/** The envelope as the wire carries it. */
interface WireReport {
  scope: { statement: string };
  axes: WireAxis[];
}

/**
 * GET the health report for one Stack, asserting the 200 every scenario expects.
 *
 * @param app - The composed application under test.
 * @param stackId - The Stack to measure.
 * @returns The body, narrowed to the envelope it must be.
 */
async function getHealth(app: Express, stackId: string): Promise<WireReport> {
  const response = await request(app).get(`${HEALTH_BASE}/${stackId}/graph/health`).expect(200);
  return response.body as WireReport;
}

/**
 * The envelope's shape, and the population behind each record.
 *
 * An axis measured over nothing would make every later assertion vacuous, so the populations
 * come first: attribution 5 in each of its three directions, A2's refusal carries none,
 * endpoint integrity 5, class composition 5 per table, the orphan check 5 — every entity row of
 * the fixture, its rejected one included, since no axis of this report applies a verdict filter
 * — the missing-relation check 0, because a pair population needs `entity` evidence rows and
 * this fixture records only `relationship` ones, and the duplicate check 0 because it is the
 * report's other refusal. That last zero is a fact about the AXIS and not about the fixture: A7
 * reports `no-verificado` over any Stack, which is why its population cannot be read as a
 * measurement of nothing. A6's zero is the other kind — `measured-empty`, the state an axis
 * reports when there is nothing to pair rather than nothing measured.
 *
 * @param app - The composed application under test.
 */
async function expectWellFormedEnvelope(app: Express): Promise<void> {
  const stack = await createPopulatedStack("health-route-envelope");

  const body = await getHealth(app, stack.stackId);

  expect(Object.keys(body)).toEqual(["scope", "axes"]);
  expect(Object.keys(body.scope)).toEqual(["statement"]);
  expect(body.axes).toHaveLength(10);
  for (const axis of body.axes) {
    expect(typeof axis.axis).toBe("string");
    expect(typeof axis.count).toBe("number");
    expect(typeof axis.population).toBe("number");
    expect(Array.isArray(axis.items)).toBe(true);
  }
  expect(body.axes.map((axis) => axis.population)).toEqual([5, 5, 5, 0, 5, 5, 5, 5, 0, 0]);
  expect(body.axes.map((axis) => axis.state)).toEqual([
    "measured",
    "measured",
    "measured",
    "no-verificado",
    "measured",
    "measured",
    "measured",
    "measured",
    "measured-empty",
    "no-verificado",
  ]);
}

/**
 * The scope statement, verbatim and by its four claims.
 *
 * @param app - The composed application under test.
 */
async function expectScopeStatement(app: Express): Promise<void> {
  const stack = await createPopulatedStack("health-route-scope");

  const body = await getHealth(app, stack.stackId);

  expect(body.scope.statement).toBe(PINNED_SCOPE_STATEMENT);
  expect(body.scope.statement).toBe(HEALTH_SCOPE_STATEMENT);
  // The claims the statement exists to make, each asserted by its own words: one Stack, the
  // wide graph and the reader that defaults the other way, the unmeasurable axis, and what
  // coverage does not mean.
  expect(body.scope.statement).toContain("measure one Stack's graph");
  expect(body.scope.statement).toContain("accepted and rejected rows are both counted");
  expect(body.scope.statement).toContain("accepted_only=true");
  expect(body.scope.statement).toContain("no-verificado");
  expect(body.scope.statement).toContain("three directions");
  expect(body.scope.statement).toContain("presence only");
  expect(body.scope.statement).toContain("never from exactly one owning document");
}

/**
 * Every axis exactly once, in a fixed order, and the same report twice.
 *
 * @param app - The composed application under test.
 */
async function expectFixedAxisOrder(app: Express): Promise<void> {
  const stack = await createPopulatedStack("health-route-order");

  const first = await getHealth(app, stack.stackId);
  const second = await getHealth(app, stack.stackId);

  expect(first.axes.map((axis) => axis.axis)).toEqual([...AXIS_ORDER]);
  // No duplicates: a report that repeated a record would double a population in any total.
  expect(new Set(first.axes.map((axis) => axis.axis)).size).toBe(AXIS_ORDER.length);
  // Same input, same report — no timestamps, no ordering taken from the physical rows.
  expect(second).toEqual(first);
}

/**
 * An unknown Stack, answered by the router's own resolver rather than a guard of its own.
 *
 * @param app - The composed application under test.
 */
async function expectUnknownStackNotFound(app: Express): Promise<void> {
  const response = await request(app)
    .get(`${HEALTH_BASE}/${UNKNOWN_UUID}/graph/health`)
    .expect(404);

  expect(response.body).toEqual({ detail: `Stack '${UNKNOWN_UUID}' not found` });
}

/**
 * A malformed Stack id, refused on the path axis before any read happens.
 *
 * @param app - The composed application under test.
 */
async function expectMalformedStackIdRejected(app: Express): Promise<void> {
  const response = await request(app).get(`${HEALTH_BASE}/not-a-uuid/graph/health`).expect(422);

  const detail = (response.body as { detail: Array<Record<string, unknown>> }).detail;
  expect(detail[0]?.["loc"]).toEqual(["path", "stackId"]);
}

/**
 * The request writes nothing: the same five tables, byte-identical afterwards.
 *
 * @param app - The composed application under test.
 */
async function expectNoGraphMutation(app: Express): Promise<void> {
  const stack = await createPopulatedStack("health-route-mutation");
  const client = state.client;
  if (client === undefined) throw new Error("the route suite needs the harness connection");

  const before = await fingerprintStackTables(client, stack.stackId);
  await getHealth(app, stack.stackId);
  const after = await fingerprintStackTables(client, stack.stackId);

  expect(divergedTables(before, after)).toEqual([]);
  expect(after).toEqual(before);
  for (const table of HEALTH_FINGERPRINT_TABLES) {
    expect(after[table].rows, `${table} changed during the health request`).toBe(before[table].rows);
  }
  expect(before.stack_documents.rows).toBe(2);
  expect(before.document_chunks.rows).toBe(4);
}

describe.skipIf(state.skipReason !== false)("graph health route (live database)", () => {
  const app: Express = createTestApp();

  it("answers a well-formed envelope: the statement and ten axes beside their populations", async () => {
    await expectWellFormedEnvelope(app);
  });

  it("states its scope: one Stack, the wide graph, the refusal, coverage not ownership", async () => {
    await expectScopeStatement(app);
  });

  it("carries every axis exactly once, in a fixed order two requests agree on", async () => {
    await expectFixedAxisOrder(app);
  });

  it("answers 404 with the canonical UUID for an unknown Stack, from the router's resolver", async () => {
    await expectUnknownStackNotFound(app);
  });

  it("answers 422 on the path axis for a malformed Stack id, before any read", async () => {
    await expectMalformedStackIdRejected(app);
  });

  it("leaves every graph table byte-identical, so the pin covers the route and not only the axes", async () => {
    await expectNoGraphMutation(app);
  });
});
