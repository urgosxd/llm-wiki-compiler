/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/conditional-default-contract.test.ts
 * @description An absent `ontology_contract` resolves to `open` for a Stack that declared an
 * ontology and to `strict` for one that declared none — the conditional default, end to end.
 *
 * WHY THIS FILE EXISTS. The ingest endpoint used to default every run to `open`, so an
 * unconfigured Stack kept every candidate the default vocabulary does not name. The
 * conditional default closes that run against the default vocabulary while leaving a
 * declared Stack byte-identical to today's open path. Both halves are asserted on the
 * same HTTP surface, and the explicit contract values are asserted beside them so the
 * conditional default cannot swallow an explicit choice.
 *
 * WHAT IS OBSERVED. The tool schema and prompt the model was really given (through the
 * recorded provider request), the rows that reached the graph, the document's audit blob,
 * the append-only `graph_events` log and the Stack's untouched `ontology` column.
 */

import "../../core/extraction-provider-env.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import request from "supertest";
import type { Express } from "express";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { withFixtureTenant } from "../fixture-tenant.js";
import { declareOntology } from "./compile-verdict-refusal-fixtures.js";
import {
  compileUrl,
  createDocument,
  createStack,
  createTestApp,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  installFetchStub,
  lastToolPrompt,
  recorded,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";

useDomainPrefix("conditional");

/** The declaration a configured Stack carries in this file. */
const DECLARATION = { entityTypes: ["COMPANY", "PERSON"], relationshipTypes: ["EMPLOYS"] };

const BODY = "Acme employs Ada Lovelace. Globex acquired nobody at all.";

/** A triplet the default vocabulary names, so both contracts admit it. */
const IN_DEFAULT = {
  subject: { type: "COMPANY", name: "Acme" },
  relation: { type: "EMPLOYS" },
  object: { type: "PERSON", name: "Ada Lovelace" },
};

/** A triplet whose relation type no vocabulary names. */
const UNKNOWN_RELATION = {
  subject: { type: "COMPANY", name: "Globex" },
  relation: { type: "ACQUIRED" },
  object: { type: "PERSON", name: "Nobody" },
};

/** A triplet whose entity type no vocabulary names, so the whole triplet is refused. */
const UNKNOWN_ENTITY = {
  subject: { type: "ALIEN_CONSTRUCT", name: "Vex" },
  relation: { type: "EMPLOYS" },
  object: { type: "PERSON", name: "Nobody" },
};

/** The app under test, rebuilt per case by the hooks below. */
let app: Express;

beforeEach(async () => {
  await deleteFixtureRows();
  app = createTestApp();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

/** One `execute` in the fixture tenant bound to `stackId`. */
async function read<T extends Record<string, unknown>>(
  stackId: string,
  statement: SQL,
): Promise<T[]> {
  const rows = await withFixtureTenant(database(), { stackId }, (tx) => tx.execute<T>(statement));
  return [...rows] as unknown as T[];
}

/** Every entity type written to the Stack's graph, sorted. */
async function entityTypesOf(stackId: string): Promise<string[]> {
  const rows = await read<{ type: string }>(
    stackId,
    sql`select distinct type from ontology_entities where stack_id = ${stackId} order by type`,
  );
  return rows.map((row) => row.type);
}

/** Every relationship row the Stack holds: its type and its ontology class. */
async function edgesOf(stackId: string): Promise<Array<{ type: string; verdict: string }>> {
  const rows = await read<{ type: string; ontology_verdict: string }>(
    stackId,
    sql`select type, ontology_verdict from ontology_relationships
        where stack_id = ${stackId} order by type`,
  );
  return rows.map((row) => ({ type: row.type, verdict: row.ontology_verdict }));
}

/** Every `graph_events` payload the Stack carries, serialised, so a row can be looked for. */
async function eventsTextOf(stackId: string): Promise<string> {
  const rows = await read<{ payloads: string }>(
    stackId,
    sql`select coalesce(jsonb_agg(e.payload order by e.seq), '[]'::jsonb)::text as payloads
        from public.graph_events e where e.stack_id = ${stackId}`,
  );
  return rows[0]?.payloads ?? "[]";
}

/** The `ontology` column of the Stack, exactly as stored. */
async function storedOntologyOf(stackId: string): Promise<unknown> {
  const rows = await read<{ ontology: unknown }>(
    stackId,
    sql`select ontology from stacks where id = ${stackId}`,
  );
  return rows[0]?.ontology ?? null;
}

/** The document's stored audit blob. */
async function auditOf(stackId: string, documentId: string): Promise<Record<string, unknown>> {
  const rows = await read<{ audit: unknown }>(
    stackId,
    sql`select audit from stack_documents where id = ${documentId}`,
  );
  return (rows[0]?.audit ?? {}) as Record<string, unknown>;
}

/** One named `$defs` slot of the tool schema the model was given. */
interface SchemaSlot {
  readonly properties?: Record<string, Record<string, unknown>>;
}

/** The `$defs` of the last completion request's tool schema, or an empty object. */
function schemaDefsOf(): Record<string, SchemaSlot> {
  interface ToolBody {
    readonly tools?: readonly {
      readonly function?: { readonly parameters?: { readonly $defs?: Record<string, SchemaSlot> } };
    }[];
  }
  const chat = recorded.filter((entry) => entry.url.endsWith("/chat/completions")).at(-1);
  return (chat?.body as ToolBody | undefined)?.tools?.[0]?.function?.parameters?.$defs ?? {};
}

/** The `type` enum of one schema slot (`Entity` or `Relation`), or `undefined` for an open run. */
function enumOf(slot: "Entity" | "Relation"): unknown {
  return schemaDefsOf()[slot]?.properties?.["type"]?.["enum"];
}

/** Ingests and compiles one document whose answer is exactly the given triplets. */
async function compileTriplets(
  stackId: string,
  documentId: string,
  triplets: readonly unknown[],
  query = "",
): Promise<void> {
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  setToolResponse([{ triplets }]);
  await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
}

/** Case 1: `strict` on the extended default vocabulary, shown to the model as an enum. */
async function undeclaredStackDefaultsToStrict(): Promise<void> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await compileTriplets(stackId, documentId, [IN_DEFAULT, UNKNOWN_RELATION, UNKNOWN_ENTITY]);

  // The enum the model was shown is the EXTENDED default vocabulary, so the families the
  // user's open runs rely on are inside it and not refused by the flip to strict.
  expect(enumOf("Entity")).toEqual(expect.arrayContaining(["STATE", "PRECONDITION", "ORDER", "COMPANY"]));
  expect(enumOf("Relation")).toEqual(expect.arrayContaining(["CONSTRAINS", "DEFINES", "CONTAINS", "ACTS_IN"]));
  expect(lastToolPrompt()).toContain("DEFINES");
  // Only what the default vocabulary admits reached the graph: the unknown predicate cost
  // its edge, the unknown entity type cost its whole triplet, and no row is rejected.
  expect(await entityTypesOf(stackId)).toEqual(["COMPANY", "PERSON"]);
  expect(await edgesOf(stackId)).toEqual([{ type: "EMPLOYS", verdict: "accepted" }]);
}

/** Case 2: a refusal writes no row and no event, and the Stack's ontology stays untouched. */
async function refusalWritesNothing(): Promise<void> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await compileTriplets(stackId, documentId, [UNKNOWN_RELATION, UNKNOWN_ENTITY]);

  expect(await edgesOf(stackId)).toEqual([]);
  expect(await eventsTextOf(stackId)).not.toContain("ACQUIRED");
  expect(await eventsTextOf(stackId)).not.toContain("ALIEN_CONSTRUCT");
  const audit = await auditOf(stackId, documentId);
  expect(audit["ontology"]).toMatchObject({ enforced: true, declared: false, rejected: 2 });
  expect((audit["ontology"] as { reason_codes: string[] }).reason_codes).toEqual([
    "UNKNOWN_ENTITY_TYPE",
    "UNKNOWN_RELATIONSHIP_TYPE",
  ]);
  expect(await storedOntologyOf(stackId)).toBeNull();
}

/** Case 3: a Stack that declares an ontology keeps the open path, byte-identical to today. */
async function declaredStackStaysOpen(): Promise<void> {
  const stackId = await createStack();
  await declareOntology(stackId, DECLARATION);
  const documentId = await createDocument(stackId, BODY);
  await compileTriplets(stackId, documentId, [IN_DEFAULT, UNKNOWN_ENTITY]);

  expect(enumOf("Entity")).toBeUndefined();
  expect(await entityTypesOf(stackId)).toEqual(["ALIEN_CONSTRUCT", "COMPANY", "PERSON"]);
  const audit = await auditOf(stackId, documentId);
  expect(audit["open"]).toMatchObject({ outside_catalog: 1, kinds: ["entity_type"] });
}

/** Case 4: an explicit `open` still opens a Stack that declares no ontology. */
async function explicitOpenStillOpens(): Promise<void> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await compileTriplets(stackId, documentId, [IN_DEFAULT, UNKNOWN_ENTITY], "?ontology_contract=open");

  expect(enumOf("Entity")).toBeUndefined();
  expect(await entityTypesOf(stackId)).toEqual(["ALIEN_CONSTRUCT", "COMPANY", "PERSON"]);
  expect((await auditOf(stackId, documentId))["open"]).toMatchObject({ outside_catalog: 1 });
}

/** Case 5: explicit `strict` and `persist` keep behaving exactly as they did. */
async function explicitStrictAndPersistUnchanged(): Promise<void> {
  const strictId = await createStack();
  await compileTriplets(strictId, await createDocument(strictId, BODY), [UNKNOWN_ENTITY], "?ontology_contract=strict");
  expect(await entityTypesOf(strictId)).toEqual(["PERSON"]);

  const persistId = await createStack();
  await compileTriplets(persistId, await createDocument(persistId, BODY), [UNKNOWN_ENTITY], "?ontology_contract=persist");
  expect(await entityTypesOf(persistId)).toEqual(["ALIEN_CONSTRUCT", "PERSON"]);
  expect(await edgesOf(persistId)).toEqual([{ type: "EMPLOYS", verdict: "rejected" }]);
}

describe.skipIf(skipReason !== false)("an absent ontology contract resolves conditionally", () => {
  it("is strict on a Stack with no declared ontology, showing the extended default enum", undeclaredStackDefaultsToStrict);
  it("writes nothing for a refused triplet and leaves the Stack's ontology untouched", refusalWritesNothing);
  it("keeps the open path on a Stack that declares its own ontology", declaredStackStaysOpen);
  it("still honours an explicit open on a Stack with no declared ontology", explicitOpenStillOpens);
  it("still honours explicit strict and persist on a Stack with no declared ontology", explicitStrictAndPersistUnchanged);
});
