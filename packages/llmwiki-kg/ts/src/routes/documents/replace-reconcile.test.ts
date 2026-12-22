/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-reconcile.test.ts
 * @description S4 THROUGH THE ROUTE: replacing a document's source retires only the subjects whose
 * sole attribution was that document, keeps what another document also states, and leaves the new
 * content's own subjects alone.
 *
 * ## The world every case starts from
 *
 * Two documents share one Stack. Document A states the edges `alpha->beta`, `alpha->gamma`,
 * `beta->gamma` and `alpha->epsilon` and five nodes; document B shares `beta->gamma` and states one
 * edge of its own (`beta->alpha`) plus the nodes of that edge. So one replacement measures every arm
 * of the rule at once:
 *
 * - `alpha->gamma`: only A ever stated it, and the new content does not. RETIRED.
 * - `beta->gamma`: A and B both state it, the new content does not. Only A's attribution closes; the
 *   edge stays live and served.
 * - `alpha->beta` and `alpha->epsilon`: only A stated them, and the new content still does. Untouched.
 * - `beta->alpha`: only B states it. Untouched.
 * - `zeta`: only A stated the node, and the new content does not. RETIRED.
 * - `gamma`: both documents state the node, and the new content does not. Only A's attribution closes.
 *
 * ## Why the graph is seeded through `consolidateEntityRows`
 *
 * The projection is the only writer of `ontology_*` and the log is its source: a fixture that
 * inserted rows by hand would be a fact no event states, and the reconciliation reads the attribution
 * rows the fold produces. The seed therefore uses the same shipped write path a compile uses, and the
 * replacement's own extraction runs against the stubbed provider.
 */
import type { Express } from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";

import { setToolResponse } from "../../core/extraction-harness.js";
import {
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "../documents-harness.js";
import {
  cleanReplaceSuite,
  documentRow,
  edgeAttributions,
  edgeRows,
  freshReplaceApp,
  nodeAttributions,
  nodeRows,
  putFile,
  retirementEvents,
  seedGraph,
  servedLabels,
  uploadVia,
} from "./replace-harness.js";

useDomainPrefix("replace-reconcile");

/** What the extraction model answers about the replacement bytes. */
const NEW_ANSWER = {
  triplets: [
    {
      subject: { type: "concept", name: "Alpha" },
      relation: { type: "causes" },
      object: { type: "concept", name: "Beta" },
    },
    {
      subject: { type: "concept", name: "Alpha" },
      relation: { type: "supports" },
      object: { type: "concept", name: "Epsilon" },
    },
  ],
  entities: [{ type: "concept", name: "Delta" }],
};

/** The scenario one replacement performs, with both document ids kept for the assertions. */
interface Scenario {
  readonly stackId: string;
  readonly docA: string;
  readonly docB: string;
  readonly response: request.Response;
}

/** One edge the answer retires: its five claim components, as the response reports them. */
function claim(from: string, to: string, type: string): Record<string, unknown> {
  return { from, to, type, polarity: null, modality: null };
}

/** Seeds document A's and document B's subjects, then replaces document A's source. */
async function replaced(app: Express): Promise<Scenario> {
  const stackId = await insertStack(uniqueDomain("reconcile"));
  const a = await uploadVia(app, stackId, "old a\n", "a.txt");
  const b = await uploadVia(app, stackId, "old b\n", "b.txt");
  await seedGraph(
    stackId,
    a.id,
    ["Alpha", "Beta", "Gamma", "Epsilon", "Zeta"],
    [
      { from: "Alpha", to: "Beta", type: "CAUSES" },
      { from: "Alpha", to: "Gamma", type: "CAUSES" },
      { from: "Beta", to: "Gamma", type: "CAUSES" },
      { from: "Alpha", to: "Epsilon", type: "SUPPORTS" },
    ],
  );
  await seedGraph(
    stackId,
    b.id,
    ["Alpha", "Beta", "Gamma"],
    [
      { from: "Beta", to: "Gamma", type: "CAUSES" },
      { from: "Beta", to: "Alpha", type: "CAUSES" },
    ],
  );
  setToolResponse([NEW_ANSWER]);
  const response = await putFile(app, stackId, a.id, "the new a body\n", "a.txt");
  return { stackId, docA: a.id, docB: b.id, response };
}

/** The edge row for one claim, or `undefined` when the Stack holds none. */
async function edgeOf(
  stackId: string,
  from: string,
  to: string,
  type: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await edgeRows(stackId);
  return rows.find((row) => row["from"] === from && row["to"] === to && row["type"] === type);
}

/** Whether the node with this identity key is retired. */
async function nodeRetired(stackId: string, identityKey: string): Promise<boolean | undefined> {
  const rows = await nodeRows(stackId);
  return rows.find((row) => row.identityKey === identityKey)?.retired;
}

/** One subject's attribution rows, live ones first, each document's own row paired with its mark. */
function sortedRows(
  rows: readonly { documentId: string; subject: string; detached: boolean }[],
  subject: string,
): readonly { documentId: string; detached: boolean }[] {
  return rows
    .filter((row) => row.subject === subject)
    .map((row) => ({ documentId: row.documentId, detached: row.detached }))
    .sort((left, right) =>
      left.detached === right.detached
        ? left.documentId.localeCompare(right.documentId)
        : Number(left.detached) - Number(right.detached),
    );
}

/** The attribution rows of one edge claim. */
async function attributionsOf(
  stackId: string,
  subject: string,
): Promise<readonly { documentId: string; detached: boolean }[]> {
  return sortedRows(await edgeAttributions(stackId), subject);
}

/** The attribution rows of one node identity key. */
async function nodeAttributionsOf(
  stackId: string,
  identityKey: string,
): Promise<readonly { documentId: string; detached: boolean }[]> {
  return sortedRows(await nodeAttributions(stackId), identityKey);
}

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("retires a sole-attribution edge and stops serving it", async () => {
  const world = await replaced(app);
  expect(world.response.status).toBe(200);
  expect(world.response.body["retiredEdges"]).toEqual([claim("alpha", "gamma", "CAUSES")]);
  expect((await edgeOf(world.stackId, "alpha", "gamma", "CAUSES"))?.["retired"]).toBe(true);
  const attributions = await attributionsOf(world.stackId, "alpha->gamma CAUSES");
  expect(attributions).toEqual([{ documentId: world.docA, detached: true }]);
  const served = await servedLabels(world.stackId);
  expect(served).not.toContain("edge:Alpha->Gamma CAUSES");
  expect(served).toContain("edge:Alpha->Beta CAUSES");
});

it.skipIf(skipReason !== false)("keeps a shared edge live and closes only this document's attribution", async () => {
  const world = await replaced(app);
  expect((await edgeOf(world.stackId, "beta", "gamma", "CAUSES"))?.["retired"]).toBe(false);
  expect(await attributionsOf(world.stackId, "beta->gamma CAUSES")).toEqual([
    { documentId: world.docB, detached: false },
    { documentId: world.docA, detached: true },
  ]);
  expect(await servedLabels(world.stackId)).toContain("edge:Beta->Gamma CAUSES");
  expect(world.response.body["retiredEdges"]).not.toContainEqual(claim("beta", "gamma", "CAUSES"));
});

it.skipIf(skipReason !== false)("leaves the edges the new content still states open and attributed", async () => {
  const world = await replaced(app);
  expect((await edgeOf(world.stackId, "alpha", "beta", "CAUSES"))?.["retired"]).toBe(false);
  expect(await attributionsOf(world.stackId, "alpha->beta CAUSES")).toEqual([
    { documentId: world.docA, detached: false },
  ]);
  expect((await edgeOf(world.stackId, "alpha", "epsilon", "SUPPORTS"))?.["retired"]).toBe(false);
  expect(await attributionsOf(world.stackId, "alpha->epsilon SUPPORTS")).toEqual([
    { documentId: world.docA, detached: false },
  ]);
  expect(await servedLabels(world.stackId)).toContain("edge:Alpha->Epsilon SUPPORTS");
});

it.skipIf(skipReason !== false)("retires a sole-attribution node and keeps a shared one", async () => {
  const world = await replaced(app);
  expect(await nodeRetired(world.stackId, "zeta")).toBe(true);
  expect(await nodeRetired(world.stackId, "gamma")).toBe(false);
  expect(await nodeAttributionsOf(world.stackId, "gamma")).toEqual([
    { documentId: world.docB, detached: false },
    { documentId: world.docA, detached: true },
  ]);
  expect(await nodeRetired(world.stackId, "alpha")).toBe(false);
  expect(await nodeRetired(world.stackId, "delta")).toBe(false);
  const served = await servedLabels(world.stackId);
  expect(served).not.toContain("node:Zeta");
  expect(served).toContain("node:Gamma");
});

it.skipIf(skipReason !== false)("leaves the sibling document's graph and row untouched", async () => {
  const world = await replaced(app);
  const before = await documentRow(world.stackId, world.docB);
  expect(await servedLabels(world.stackId)).toContain("edge:Beta->Alpha CAUSES");
  expect(await attributionsOf(world.stackId, "beta->alpha CAUSES")).toEqual([
    { documentId: world.docB, detached: false },
  ]);
  expect(await documentRow(world.stackId, world.docB)).toEqual(before);
});

it.skipIf(skipReason !== false)("records the act's reason and actor on every retirement", async () => {
  const world = await replaced(app);
  const events = await retirementEvents(world.stackId);
  expect(events.map((event) => event.eventType)).toEqual(["NodeRetired", "EdgeRetired"]);
  for (const event of events) {
    expect(event.payload["reason"]).toBe("source_replaced");
    expect(event.payload["actor"]).toBe("documents-api");
  }
});
