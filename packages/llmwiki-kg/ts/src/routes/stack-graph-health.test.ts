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
import { sql } from "drizzle-orm";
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
import { newStack } from "../schema-open-classification-harness.js";
import { UNKNOWN_UUID, createTestApp, state } from "./aks-harness.js";

/** The endpoint under test, spelled once so a relocation cannot leave a literal behind. */
const HEALTH_BASE = "/domain/kg/stacks";

/**
 * The scope statement, pinned VERBATIM and independently: written out rather than derived from
 * the module's constant, because a pin that read the constant would agree with any edit to it.
 * Its absence clause names the stamps that DO exist — the entity's last_seen_at, the edge's
 * classification_updated_at — and the designation that DOES exist (the supersession columns,
 * cited where they are declared, with a writer on each table) before what does not: a DERIVATION.
 * A mark is written only when a caller states it, nothing derives one, and the axis reads no
 * designation — so which of two never-superseded rows for a path is CURRENT stays undecided.
 */
const PINNED_SCOPE_STATEMENT =
  "These axes measure one Stack's graph and nothing outside it: every count is taken over " +
  "that Stack's own ontology entities and relationships. They measure the WIDE graph — " +
  "accepted and rejected rows are both counted, as GET /domain/kg/stacks/{stackId}/graph " +
  "defaults to and NOT as GET /aks/v1/export defaults to (accepted_only=true) — so every " +
  "figure here is the graph before any verdict filter, and the split between the two classes " +
  "is stated by the class-composition axes rather than applied by this report. One axis is " +
  "unmeasurable: staleness is no-verificado, because what fed an extraction IS recorded — " +
  "kg_evidence keeps the document and chunk each candidate came from, entity and " +
  "relationship alike (db/schema.sql:689-710), and its document_id reaches the document " +
  "version's stack_documents.source_hash (db/schema.sql:61) — while the designation that " +
  "would say which document row for a given storage_path is current is written only when a " +
  "caller states it and nothing derives it: the columns exist — superseded_at, " +
  "superseded_by, superseded_reason on stack_documents and on ontology_relationships " +
  "(db/schema.sql:773-778) — and superseded_at null means current; a relationship row's " +
  "supersession does have a writer, since an EdgeSuperseded event states it and the single " +
  "projector writes superseded_at and superseded_by on ontology_relationships, and a " +
  "document row's does too, since a DocumentSuperseded event states it and the command that " +
  "appends it writes superseded_at and superseded_by on stack_documents in the same " +
  "transaction from that event's instant, while superseded_reason is never written on either " +
  "table because the why lives in the log, and this axis reads no designation at all; a document " +
  "row is ADDRESSED by (stack_id, storage_path), and unique_hash_per_stack (db/schema.sql:75) " +
  "is the only uniqueness the schema carries — on the digest, not the address — so storage_path " +
  "is not unique, nothing forbids two never-superseded rows being designated current at " +
  "once, and the current-row indexes are partial and non-unique (db/schema.sql:783-784), so " +
  "a predicate saying this evidence was produced before the document's current version " +
  "cannot be written. No entity-side instant settles it either: an entity row does carry " +
  "last_seen_at (db/schema.sql:159), while a relationship row carries neither last_seen_at " +
  "nor updated_at (db/schema.sql:181-204) and its later stamps are the classification pass's " +
  "— jev_classified_at (db/schema.sql:417) and classification_updated_at (db/schema.sql:420) " +
  "— which record the verdict being re-judged, not the edge being re-extracted. Attribution " +
  "is stated in three directions, none of them ownership: the structural zero counts rows " +
  "that have no document column at all, the coverage ratio counts rows whose endpoints are " +
  "each backed by a document SET, and the evidence-presence count counts the relationship " +
  "rows no kg_evidence row resolved to at all, so a zero there says every row is evidenced — " +
  "presence only, never ownership, because evidence is recorded per candidate and one row " +
  "may be merged from many candidates, so a row with evidence came from a set of documents " +
  "and never from exactly one owning document.";

/** The sixteen axis ids, in the order a report must carry them. */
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
  "A8-type-undeclared",
  "A8-type-unused",
  "A9-relationship-domain-range",
  "A10-graph-cycles",
  "A11-type-composition/entities",
  "A11-type-composition/relationships",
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
 * The six records appended after A7 are all `no-verificado` with population 0, and they are
 * REFUSED rather than `measured-empty` for two different reasons, neither of them about this
 * fixture's rows. `stacks.ontology` is NULL for this Stack — `newStack` inserts only `name` and
 * `domain` (`schema-open-classification-harness.ts:318-324`) and the column is a nullable jsonb
 * with no default (`db/schema.sql:273`) — so A8's two directions have no second side to compare
 * against (`NO_ONTOLOGY_REASON`), A9 has no domain or range to judge (`NO_ONTOLOGY_REASON`), and
 * A11 has no declared type name to count rows under (`NO_ONTOLOGY_COMPOSITION_REASON`). A10's
 * refusal is the one that does not depend on this Stack at all: no declaration can name an
 * acyclic relationship type, because the constraint shape has no such field
 * (`NO_ACYCLIC_TYPE_REASON`). A zero from any of them would read as a comparison that found
 * nothing, which is why none of them carries a figure.
 *
 * @param app - The composed application under test.
 */
async function expectWellFormedEnvelope(app: Express): Promise<void> {
  const stack = await createPopulatedStack("health-route-envelope");

  const body = await getHealth(app, stack.stackId);

  expect(Object.keys(body)).toEqual(["scope", "axes"]);
  expect(Object.keys(body.scope)).toEqual(["statement"]);
  expect(body.axes).toHaveLength(16);
  for (const axis of body.axes) {
    expect(typeof axis.axis).toBe("string");
    expect(typeof axis.count).toBe("number");
    expect(typeof axis.population).toBe("number");
    expect(Array.isArray(axis.items)).toBe(true);
  }
  expect(body.axes.map((axis) => axis.population)).toEqual([
    5, 5, 5, 0, 5, 5, 5, 5, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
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
    "no-verificado",
    "no-verificado",
    "no-verificado",
    "no-verificado",
    "no-verificado",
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

/**
 * The declaration the ontology case stores in `stacks.ontology`.
 *
 * Two entity types, two relationship types, and ONE constrained pair. Every name is already upper
 * case because `validateOntology` normalises each DECLARED name through `normalizeType`
 * (`core/ontology.ts`) while the comparison against a stored value is exact and case-sensitive, so
 * a lower-case declaration would make the two sides disagree for a reason that has nothing to do
 * with this case.
 */
const DECLARED_ONTOLOGY = {
  entityTypes: ["SYSTEM", "COMPONENT"],
  relationshipTypes: ["OWNS", "MENTIONS"],
  relationships: [{ type: "OWNS", domains: ["SYSTEM"], ranges: ["COMPONENT"] }],
} as const;

/**
 * The entity rows the ontology case stores.
 *
 * `SYSTEM` twice, and `SERVICE` once: `SERVICE` is a type the Stack STORES and the declaration
 * never names, which is A8's undeclared direction. No row carries `COMPONENT`, which is A8's
 * unused direction — the declaration names it and nothing uses it.
 */
const DECLARED_STACK_ENTITIES = [
  { name: "Billing Service", type: "SYSTEM" },
  { name: "Payment Gateway", type: "SYSTEM" },
  { name: "Batch Worker", type: "SERVICE" },
] as const;

/**
 * The relationship rows it stores, indexed into {@link DECLARED_STACK_ENTITIES}.
 *
 * `OWNS` joins a `SYSTEM` to a `SERVICE`, and the declared range is `[COMPONENT]`, so that pair is
 * the violation A9 must report. The `MENTIONS` row is permitted — the declaration constrains no
 * pair for that type — so A9's population is TWO relationship rows and cannot be its own
 * numerator.
 */
const DECLARED_STACK_RELATIONSHIPS = [
  { type: "OWNS", from: 0, to: 2 },
  { type: "MENTIONS", from: 1, to: 0 },
] as const;

/**
 * A Stack that DECLARES an ontology and holds rows that contradict it.
 *
 * Every other case here measures a Stack whose `stacks.ontology` column is NULL — the harness's
 * `newStack` inserts only `name` and `domain` (`schema-open-classification-harness.ts:318-324`) —
 * so the six records appended after A7 are all REFUSED. The axis suites prove A8 and A9 CAN fire;
 * nothing proved they fire through the SERVED report, and this fixture supplies the declaration
 * that lets them: a Stack whose rows disagree with its own ontology, stored the way the index
 * stores that column.
 *
 * What each row is FOR is documented on the three constants above, so this function stays the
 * fixture's mechanics.
 *
 * @param slug - The Stack's name and its unique domain; visible in a failure message.
 * @returns The Stack's id.
 */
async function createDeclaredOntologyStack(slug: string): Promise<string> {
  const client = state.client;
  const db = state.database;
  if (client === undefined || db === undefined) {
    throw new Error("the route suite needs the harness connection");
  }
  const stackId = await newStack(client, slug);
  // `JSON.stringify(...)::jsonb`, the index's own write idiom for this column. A bare object — or a
  // driver that double-encodes one — hands the column a jsonb STRING, which passes `jsonb` and
  // violates only the SHAPE check `valid_ontology_is_object` (`db/schema.sql:276-280`).
  await db.execute(
    sql`update stacks set ontology = ${JSON.stringify(DECLARED_ONTOLOGY)}::jsonb where id = ${stackId}`,
  );
  const ids: string[] = [];
  for (const entity of DECLARED_STACK_ENTITIES) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${entity.name}, ${entity.type}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost ${entity.name}`);
    ids.push(id);
  }
  for (const relationship of DECLARED_STACK_RELATIONSHIPS) {
    const from = ids[relationship.from];
    const to = ids[relationship.to];
    if (from === undefined || to === undefined) {
      throw new Error(`the "${relationship.type}" row names an entity the fixture never created`);
    }
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, ${relationship.type})`;
  }
  return stackId;
}

/**
 * One axis record from a report, refusing a report that omits it.
 *
 * The envelope case pins the axis LIST; this case pins what three of those records SAY once the
 * Stack declares something, and a missing record is a failed lookup rather than a silent skip.
 *
 * @param body - The report the route served.
 * @param axis - The axis id wanted.
 * @returns That record.
 */
function axisRecord(body: WireReport, axis: string): WireAxis {
  const found = body.axes.find((candidate) => candidate.axis === axis);
  if (found === undefined) throw new Error(`the report carries no ${axis} record`);
  return found;
}

/**
 * A8, both directions, measured through the route rather than refused.
 *
 * Every figure is derived from {@link DECLARED_ONTOLOGY} and the rows beside it, never copied:
 *
 * - the type values the rows HOLD, counted once each: `SYSTEM`, `SERVICE`, `OWNS`, `MENTIONS` —
 *   four, and that is the undeclared record's population.
 * - undeclared: `SERVICE` is stored and the declaration never names it, so one finding.
 * - the types the declaration NAMES, again once each: `SYSTEM`, `COMPONENT`, `OWNS`, `MENTIONS` —
 *   four, and that is the unused record's population. `COMPONENT` is the one no row uses, so one
 *   finding, and it is an `info` because a declaration ahead of its graph is not a defect.
 *
 * @param body - The report the route served for the declared Stack.
 */
function expectTypeConsistencyMeasured(body: WireReport): void {
  const undeclared = axisRecord(body, "A8-type-undeclared");
  expect(undeclared.state).toBe("measured");
  expect(undeclared.count).toBe(1);
  expect(undeclared.population).toBe(4);
  expect(undeclared.items).toEqual([
    { id: "SERVICE", detail: 'entity type "SERVICE" is not declared in the index ontology' },
  ]);

  const unused = axisRecord(body, "A8-type-unused");
  expect(unused.state).toBe("measured");
  expect(unused.count).toBe(1);
  expect(unused.population).toBe(4);
  expect(unused.items).toEqual([
    {
      id: "COMPONENT",
      detail: 'ontology declares entity type "COMPONENT" but no entity in this index uses it',
    },
  ]);
}

/**
 * A9, measured through the route: one violating pair beside the two rows it judged.
 *
 * `OWNS` is the only relationship type the declaration constrains — domains `[SYSTEM]`, ranges
 * `[COMPONENT]` — and the row it constrains joins `SYSTEM` to `SERVICE`, which is outside that
 * range. One finding, over the Stack's TWO relationship rows: the `MENTIONS` row is a type the
 * declaration leaves unconstrained, so it can violate nothing and produces no finding.
 *
 * @param body - The report the route served for the declared Stack.
 */
function expectRelationshipConsistencyMeasured(body: WireReport): void {
  const pairs = axisRecord(body, "A9-relationship-domain-range");

  expect(pairs.state).toBe("measured");
  expect(pairs.count).toBe(1);
  expect(pairs.population).toBe(2);
  expect(pairs.items).toEqual([
    {
      id: "OWNS",
      detail:
        'relationship type "OWNS" connects SYSTEM to SERVICE, which the ontology does not permit: ' +
        '"OWNS" allows domains [SYSTEM] and ranges [COMPONENT]',
    },
  ]);
}

/**
 * A declared Stack whose rows contradict the declaration, measured through the route.
 *
 * @param app - The composed application under test.
 */
async function expectOntologyContradictionsMeasured(app: Express): Promise<void> {
  const stackId = await createDeclaredOntologyStack("health-route-ontology");
  const body = await getHealth(app, stackId);

  expectTypeConsistencyMeasured(body);
  expectRelationshipConsistencyMeasured(body);
}

describe.skipIf(state.skipReason !== false)("graph health route (live database)", () => {
  const app: Express = createTestApp();

  it("answers a well-formed envelope: the statement and sixteen axes beside their populations", async () => {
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

  it("measures a declared ontology's contradictions instead of refusing them, through the route", async () => {
    await expectOntologyContradictionsMeasured(app);
  });
});
