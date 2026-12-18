/**
 * @file packages/llmwiki-kg/ts/src/routes/stack-graph-contested.test.ts
 * @description `GET /domain/kg/stacks/{stackId}/graph` — the derived contradiction mark on an
 * edge, and the report of what a quarantine block withheld from the page.
 *
 * ## Why this file is separate from `stack-graph.test.ts`
 *
 * That suite pins the envelope a renderer consumes and seeds nothing but graph rows. Every case
 * here needs a row of a DIFFERENT table — a verdict, a finding, an affected row, a block — and
 * mixing the two would make the payload pin depend on the contradiction subsystem in both
 * directions.
 *
 * ## The claim this file exists to falsify
 *
 * "`contested` is an assertion and only `contested` is." That sentence is what makes the mark
 * worth serving, so the cases are built around its two failure modes: an unknown rendered as
 * clean, and a clean bill of health invented from one compatible evaluation. Both would read as
 * a settled row, which is the defect the feature removes.
 *
 * ## The rule the withheld report must not break
 *
 * The summary is ANSWERABLE and not VISIBLE. Its counts must equal what the filter removed, its
 * reasons must name the judgement, and the payload must disclose nothing about the rows it
 * withheld — no id, no label, no edge type. The last case proves the two predicates move
 * together by lifting one hold and watching the rows AND the count change in the same response.
 */
import { afterAll, beforeEach, expect, it } from "vitest";
import type { Express } from "express";
import request from "supertest";
import { sql } from "drizzle-orm";

import type { AffectedRowInput } from "../core/contradiction/affected-rows.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import { resolveContradictionBlock } from "../core/lint/contradiction-quarantine-store.js";
import {
  persistContradictionVerdicts,
  type ContradictionVerdictInput,
} from "../core/lint/contradiction-verdict-store.js";
import {
  createFixture,
  createTestApp,
  database,
  deleteFixtureRows,
  state,
  useDomainPrefix,
} from "./aks-harness.js";
import type { Fixture } from "./aks-harness.js";
import { withFixtureTenant } from "./fixture-tenant.js";

useDomainPrefix("stackgraphmark");

/** The database gate every case in this file shares. */
const skip = state.skipReason !== false;

/** The endpoint under test, spelled once. */
const GRAPH_BASE = "/domain/kg/stacks";

/** The rule an `edge-pair` verdict raises, which is also what a finding of that pair carries. */
const RULE = "kg.semantic-contradiction";

/** The stored id of the judgement the held cases write; the summary must name it and no row. */
const FINDING = "kgf:0123456789abcdef";

/** The second judgement, used where one row is held twice. */
const OTHER_FINDING = "kgf:fedcba9876543210";

/** Node keys, in declaration order: the list a node must have EXACTLY, mark included. */
const NODE_KEYS = [
  "id",
  "label",
  "type",
  "confidence",
  "verified",
  "properties",
  "ontology_classification",
] as const;

/** One reason a block withheld rows, as the payload serves it. */
interface WithheldKind {
  count: number;
  reasons: Array<{ finding_id: string; rule: string; count: number }>;
}

/** The render payload, as this suite reads it. */
interface GraphBody {
  node_count: number;
  edge_count: number;
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
  withheld: { nodes: WithheldKind; edges: WithheldKind };
}

/** The app under test; the graph route is the only surface this suite drives. */
function app(): Express {
  return createTestApp();
}

/** The graph of one fixture, asserting the 200 every case below expects. */
async function graphOf(stackId: string): Promise<GraphBody> {
  const response = await request(app()).get(`${GRAPH_BASE}/${stackId}/graph`).expect(200);
  return response.body as GraphBody;
}

/** The mark one served edge carries, found by id so edge order cannot hide a regression. */
function markOf(body: GraphBody, edgeId: string): unknown {
  return body.edges.find((edge) => edge["id"] === edgeId)?.["contested"];
}

/** One `edge-pair` verdict over the fixture's two edges, as the production writer receives it. */
function pairVerdict(fixture: Fixture, classification: string): ContradictionVerdictInput {
  return {
    candidateKey: `${fixture.stackId}|Gateway|USED_BY||`,
    kind: "edge-pair",
    claimAId: fixture.relationshipIds.uses,
    claimBId: fixture.relationshipIds.has,
    rule: RULE,
    classification,
    severityBand: null,
    confidence: 0.9,
    sufficiency: null,
    explanation: null,
    becameFinding: false,
    findingId: null,
  };
}

/** Store one verdict through the production writer, tenant bound. */
async function writeVerdict(fixture: Fixture, classification: string): Promise<void> {
  await withFixtureTenant(database(), { stackId: fixture.stackId }, async (tx) => {
    await persistContradictionVerdicts(tx, fixture.stackId, [pairVerdict(fixture, classification)]);
  });
}

/**
 * Record one grave finding over `rows` and open the block that holds them.
 *
 * Written through `persistContradictionFindings` rather than by inserting the four rows, so what
 * is asserted is that a REAL judgement stops a row, not that a fixture's columns are read.
 *
 * @param fixture - The Stack the rows belong to.
 * @param rows - The stored rows the judgement names.
 * @param findingId - The `kgf:` id the judgement is recorded under.
 * @returns The `res_` token the hold is answered with.
 */
async function holdRows(
  fixture: Fixture,
  rows: readonly AffectedRowInput[],
  findingId = FINDING,
): Promise<string> {
  const stored = await withFixtureTenant(database(), { stackId: fixture.stackId }, async (tx) =>
    persistContradictionFindings(
      tx,
      fixture.stackId,
      [
        {
          id: findingId,
          rule: RULE,
          severity: "error",
          threat: "HIGH",
          tier: "provider-judgement",
          class: rows[0]?.kind === "entity" ? "entity" : "relationship",
          subject: "cita",
          message: `the classifier judged the assertions behind ${findingId} contradictory`,
          affectedRows: rows,
        },
      ],
      contradictionEvidenceFingerprint({
        stackId: fixture.stackId,
        touchedEntityIds: [],
        writtenRelationships: 0,
      }),
    ),
  );
  const [block] = stored.openBlocks;
  if (block === undefined) throw new Error("the grave finding opened no block");
  return block.token;
}

/** Answer one block, which is the only thing that changes what the route serves. */
async function justify(fixture: Fixture, token: string): Promise<void> {
  await withFixtureTenant(database(), { stackId: fixture.stackId }, async (tx) => {
    const outcome = await resolveContradictionBlock(
      tx,
      fixture.stackId,
      token,
      "justified",
      "the fixture justified this block to test what it unblocks",
      "fixture@example.test",
    );
    if (outcome.kind !== "resolved") throw new Error(`block not resolved: ${outcome.kind}`);
  });
}

/**
 * Overwrite the hold's status with a value OUTSIDE this build's vocabulary.
 *
 * `kg_contradiction_blocks.status` carries no CHECK, deliberately, and its only writer
 * (`resolveContradictionBlock`) refuses anything outside `open | justified | rejected`, so the value
 * has to be written here directly. That is exactly the situation a hand-edited or older-derivation
 * row creates in production, and the predicate has to survive it.
 */
async function writeUnknownBlockStatus(fixture: Fixture, status: string): Promise<void> {
  await withFixtureTenant(database(), { stackId: fixture.stackId }, async (tx) => {
    await tx.execute(sql`
      update kg_contradiction_blocks set status = ${status} where stack_id = ${fixture.stackId}
    `);
  });
}

/** The two rows the held cases name: `Rate Limit` and the edge that reaches it. */
function held(fixture: Fixture): readonly AffectedRowInput[] {
  return [
    { kind: "entity", rowId: fixture.entityIds.limit },
    { kind: "relationship", rowId: fixture.relationshipIds.has },
  ];
}

beforeEach(async () => {
  if (!skip) await deleteFixtureRows();
});

afterAll(async () => {
  if (skip) return;
  await deleteFixtureRows();
});

it.skipIf(skip)("marks both edges of a pair a stored verdict found contradictory", async () => {
  const fixture = await createFixture();
  await writeVerdict(fixture, "direct_contradiction");

  const body = await graphOf(fixture.stackId);

  // A verdict anchors TWO claims, so both of them carry the mark: one judgement contests both
  // rows it compared, and serving it on one side only would be half the finding.
  expect(markOf(body, fixture.relationshipIds.uses)).toEqual({
    resolution: "contested",
    rules: [RULE],
  });
  expect(markOf(body, fixture.relationshipIds.has)).toEqual({
    resolution: "contested",
    rules: [RULE],
  });
});

it.skipIf(skip)("serves an edge no verdict names as UNKNOWN, and never as uncontested", async () => {
  const fixture = await createFixture();

  const body = await graphOf(fixture.stackId);

  // `toEqual` on the exact object, so a `?? { resolution: "uncontested" }` default fails here
  // rather than shipping. The absence of a verdict is not evidence that a judgement was made.
  expect(body.edges.map((edge) => edge["contested"])).toEqual([
    { resolution: "unknown" },
    { resolution: "unknown" },
  ]);
  expect(JSON.stringify(body)).not.toContain("uncontested");
});

it.skipIf(skip)("does not call an edge contested when the only judgement found it compatible", async () => {
  const fixture = await createFixture();
  await writeVerdict(fixture, "compatible");

  const body = await graphOf(fixture.stackId);

  // A verdict row exists, and it still asserts nothing. One compatible PAIR is not a clean EDGE:
  // every other pair this edge belongs to is unevaluated, so the honest answer is UNKNOWN. The
  // two lies this forbids are "contested" here and "uncontested" anywhere.
  expect(markOf(body, fixture.relationshipIds.uses)).toEqual({ resolution: "unknown" });
  expect(JSON.stringify(body)).not.toContain("uncontested");
});

it.skipIf(skip)("carries no contradiction mark on a node at all", async () => {
  const fixture = await createFixture();
  await writeVerdict(fixture, "direct_contradiction");

  const body = await graphOf(fixture.stackId);

  // Asserted as the exact key list rather than a null check: the key must be ABSENT, not present
  // and empty. A verdict anchors relationship rows only, so a node mark would have to be inferred
  // from incident edges — a claim the data does not contain.
  for (const node of body.nodes) {
    expect(Object.keys(node)).toEqual([...NODE_KEYS]);
    expect(Object.hasOwn(node, "contested")).toBe(false);
  }
});

it.skipIf(skip)("counts exactly the rows a block removed, per kind, and names the judgement", async () => {
  const fixture = await createFixture();
  await holdRows(fixture, held(fixture));

  const body = await graphOf(fixture.stackId);

  expect(body.withheld).toEqual({
    nodes: { count: 1, reasons: [{ finding_id: FINDING, rule: RULE, count: 1 }] },
    edges: { count: 1, reasons: [{ finding_id: FINDING, rule: RULE, count: 1 }] },
  });
  // The number is only honest if it equals what the payload does not carry: one node and one edge
  // are gone, and the two counts above are the same one each.
  expect([body.node_count, body.edge_count]).toEqual([2, 1]);
  expect(body.nodes.map((node) => node["id"])).toEqual([
    fixture.entityIds.gateway,
    fixture.entityIds.model,
  ]);
  expect(body.edges.map((edge) => edge["id"])).toEqual([fixture.relationshipIds.uses]);
});

it.skipIf(skip)("names the reason a row was withheld and reveals nothing about the row", async () => {
  const fixture = await createFixture();
  await holdRows(fixture, held(fixture));

  const body = await graphOf(fixture.stackId);

  expect(Object.keys(body.withheld)).toEqual(["nodes", "edges"]);
  expect(Object.keys(body.withheld.nodes)).toEqual(["count", "reasons"]);
  expect(Object.keys(body.withheld.edges.reasons[0] as object)).toEqual([
    "finding_id",
    "rule",
    "count",
  ]);
  // The line the scope ruling draws: answerable, not visible. No id, no label and no type of a
  // withheld row appears anywhere in the payload, in any casing or spelling.
  const wire = JSON.stringify(body);
  expect(wire).not.toContain(fixture.entityIds.limit);
  expect(wire).not.toContain(fixture.relationshipIds.has);
  expect(wire).not.toContain("Rate Limit");
});

it.skipIf(skip)("reports a measured zero for the holds it read and found none of", async () => {
  const fixture = await createFixture();

  const body = await graphOf(fixture.stackId);

  // A zero here is a MEASUREMENT: the count ran inside the request transaction on a Stack the
  // resolver had just confirmed exists, so it cannot mean "not read". An unread Stack never
  // reaches this object — it answers the resolver's 404 instead.
  expect(body.withheld).toEqual({
    nodes: { count: 0, reasons: [] },
    edges: { count: 0, reasons: [] },
  });
});

it.skipIf(skip)("counts the ROW once when two judgements hold it, and names both", async () => {
  const fixture = await createFixture();
  await holdRows(fixture, [{ kind: "entity", rowId: fixture.entityIds.limit }], FINDING);
  await holdRows(fixture, [{ kind: "entity", rowId: fixture.entityIds.limit }], OTHER_FINDING);

  const body = await graphOf(fixture.stackId);

  // One row was removed and is attributable twice. Stating the number and stating why are two
  // different questions: `count` is ROWS, `reasons` is per judgement, so the reasons out-sum the
  // count on purpose rather than double-counting a row the payload withheld once.
  expect(body.withheld.nodes).toEqual({
    count: 1,
    reasons: [
      { finding_id: FINDING, rule: RULE, count: 1 },
      { finding_id: OTHER_FINDING, rule: RULE, count: 1 },
    ],
  });
});

it.skipIf(skip)("serves the rows and empties the summary when the block is justified", async () => {
  const fixture = await createFixture();
  const token = await holdRows(fixture, held(fixture));

  const heldBody = await graphOf(fixture.stackId);
  await justify(fixture, token);
  const servedBody = await graphOf(fixture.stackId);

  // The proof that the count and the filter are ONE predicate: the same act that stops hiding the
  // rows stops counting them, in the same response. A summary computed by a second query would be
  // free to disagree here, and that disagreement is exactly what it must not be able to do.
  expect([heldBody.node_count, heldBody.edge_count]).toEqual([2, 1]);
  expect([servedBody.node_count, servedBody.edge_count]).toEqual([3, 2]);
  expect(servedBody.withheld).toEqual({
    nodes: { count: 0, reasons: [] },
    edges: { count: 0, reasons: [] },
  });
});

it.skipIf(skip)("still hides and still counts a hold under a status this build cannot interpret", async () => {
  const fixture = await createFixture();
  await holdRows(fixture, [{ kind: "relationship", rowId: fixture.relationshipIds.has }]);
  // `escalated` is not one of `open | justified | rejected`. The predicate reads "not justified",
  // so it fails CLOSED here: the edge stays hidden AND stays counted, because a summary that went
  // quiet about a row it cannot explain would be the false zero this feature removes.
  await writeUnknownBlockStatus(fixture, "escalated");

  const body = await graphOf(fixture.stackId);

  expect(body.edges.map((edge) => edge["id"])).toEqual([fixture.relationshipIds.uses]);
  expect([body.node_count, body.edge_count]).toEqual([3, 1]);
  expect(body.withheld).toEqual({
    nodes: { count: 0, reasons: [] },
    edges: { count: 1, reasons: [{ finding_id: FINDING, rule: RULE, count: 1 }] },
  });
});
