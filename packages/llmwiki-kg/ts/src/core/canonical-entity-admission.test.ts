/**
 * @file packages/llmwiki-kg/ts/src/core/canonical-entity-admission.test.ts
 * @description Entity-name canonicalization reaches rows, keys and edges at admission (S1, S3, S5).
 *
 * Observed through the public write path only — `registerDocumentRow` then
 * `consolidateEntityRows` / `consolidateRelationshipRowsDetailed` — and read back from the
 * projected tables. No internal helper is called and no schema object is inspected directly.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createDatabase, type Database } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { withClient } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { canonicalEntityName } from "./catalog/canonical-entity.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "./document-consolidation.js";
import type {
  ConsolidationEntity,
  ConsolidationRelationship,
} from "./document-consolidation.js";
import { createKgEmitter } from "./kg-events/index.js";
import { ACCEPTED_CLASS } from "./kg-events/vocabulary.js";
import { bindCallerStack } from "./stack_resolver.js";

/** This process's database, and the gate for every case below. */
const probe = await suiteDatabase("Canonical entity admission needs a Postgres database.");

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

/** The fixture Stacks this file created, dropped in one place. */
const stacks = new FixtureStacks();

afterAll(async () => {
  if (!skipped) await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
});

/** A stored entity row, on the columns this file asserts. */
type EntityRow = {
  readonly id: string;
  readonly name: string;
  readonly identity_key: string;
};

/** A stored edge row joined to its endpoint names. */
type EdgeRow = {
  readonly type: string;
  readonly predicate: string | null;
  readonly source: string;
  readonly target: string;
};

/** Runs `work` inside one transaction on this process's database. */
function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) => createDatabase(client).transaction(work));
}

/** A fresh fixture Stack id, remembered for cleanup. */
async function createStack(): Promise<string> {
  const stackId = randomUUID();
  const domain = `canonical-entity-${stackId.slice(0, 8)}`;
  await inTransaction((tx) =>
    tx.execute(sql`insert into stacks (id, name, domain) values (${stackId}, ${domain}, ${domain})`),
  );
  stacks.add(stackId);
  return stackId;
}

/** One extracted entity row, as the write path's own input type. */
function entityOf(name: string): ConsolidationEntity {
  return { name, type: "STATE", description: "", confidence: 0.7, sourceChunkIndices: [] };
}

/** One verbatim edge between two endpoint spellings. */
function relationshipOf(fromEntityName: string, toEntityName: string): ConsolidationRelationship {
  return {
    fromEntityName,
    toEntityName,
    type: "RELATES_TO",
    predicate: "Deja sin efecto",
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [],
  };
}

/** Writes one edge through the public relationship pass and reads the graph back. */
async function writeEdge(
  tx: Database,
  stackId: string,
  names: ReadonlyMap<string, string>,
  from: string,
  to: string,
): Promise<{
  outcome: Awaited<ReturnType<typeof consolidateRelationshipRowsDetailed>>;
  rows: readonly EdgeRow[];
  entities: readonly EntityRow[];
}> {
  const outcome = await consolidateRelationshipRowsDetailed(tx, stackId, [relationshipOf(from, to)], names);
  return { outcome, rows: await readEdges(tx, stackId), entities: await readEntities(tx, stackId) };
}

/** Every entity row of `stackId`, ordered by name. */
function readEntities(tx: Database, stackId: string): Promise<EntityRow[]> {
  return tx.execute<EntityRow>(sql`
    select id, name, identity_key from ontology_entities
    where stack_id = ${stackId} order by name
  `);
}

/** Every edge row of `stackId`, joined to the stored endpoint names. */
function readEdges(tx: Database, stackId: string): Promise<EdgeRow[]> {
  return tx.execute<EdgeRow>(sql`
    select edge.type, edge.predicate, source.name as source, target.name as target
    from ontology_relationships edge
    join ontology_entities source on source.id = edge.from_entity_id
    join ontology_entities target on target.id = edge.to_entity_id
    where edge.stack_id = ${stackId}
    order by edge.type, edge.predicate
  `);
}

/** Registers one document and admits the given entity names under it. */
async function admitEntities(
  tx: Database,
  stackId: string,
  label: string,
  names: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const documentId = await registerDocumentRow(tx, {
    stackId,
    source: `canonical-entity/${stackId}/${label}.md`,
    body: `${label} body`,
    title: `${label}.md`,
  });
  return await consolidateEntityRows(tx, stackId, documentId, names.map(entityOf));
}

it.skipIf(skipped)("leaves an existing row's identity_key untouched when a later admission canonicalizes (S5a)", async () => {
  const stackId = await createStack();
  const seeded = await inTransaction(async (tx) => {
    await admitEntities(tx, stackId, "first", ["activo"]);
    const before = await readEntities(tx, stackId);
    await admitEntities(tx, stackId, "second", ["estado Activo", "Active"]);
    return { before, after: await readEntities(tx, stackId) };
  });
  expect(seeded.before).toHaveLength(1);
  expect(seeded.after).toHaveLength(1);
  expect(seeded.after[0]?.id).toBe(seeded.before[0]?.id);
  expect(seeded.after[0]?.identity_key).toBe("activo");
  expect(seeded.after[0]?.name).toBe("activo");
});

it.skipIf(skipped)("folds every mapped surface form into one identity key and one activo row (S5b)", async () => {
  const stackId = await createStack();
  const variants = ["estado Activo", "Active", "activation", "activo", "become active"];
  const observed = await inTransaction(async (tx) => {
    const names = await admitEntities(tx, stackId, "mapped", variants);
    return { names: [...names], rows: await readEntities(tx, stackId) };
  });
  expect(observed.rows).toHaveLength(1);
  expect(observed.rows[0]?.name).toBe("activo");
  expect(observed.rows[0]?.identity_key).toBe("activo");
  expect(observed.names).toEqual([["activo", observed.rows[0]?.id]]);
});

it.skipIf(skipped)("folds both activación spellings into the activo identity and display (S3)", async () => {
  const stackId = await createStack();
  const rows = await inTransaction(async (tx) => {
    await admitEntities(tx, stackId, "accented", ["activación", "estado Activación"]);
    return await readEntities(tx, stackId);
  });
  expect(rows.map((row) => [row.name, row.identity_key])).toEqual([["activo", "activo"]]);
});

it.skipIf(skipped)("keeps a legacy activacion row while activación and signature fold into activo and firma (S4f)", async () => {
  const stackId = await createStack();
  const observed = await inTransaction(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const emitter = createKgEmitter(tx, stackId);
    const legacyId = randomUUID();
    await emitter.emit({
      eventType: "NodeDeclared",
      identityKey: "activacion",
      id: legacyId,
      name: "activación",
      type: "STATE",
      description: "",
      confidence: 0.7,
      properties: {},
      documentId: null,
      class: ACCEPTED_CLASS,
    });
    const names = await admitEntities(tx, stackId, "bilingual", ["activación", "signature", "firma", "signing"]);
    return { legacyId, names, rows: await readEntities(tx, stackId) };
  });
  const byKey = new Map(observed.rows.map((row) => [row.identity_key, row]));
  expect(observed.rows).toHaveLength(3);
  expect([...byKey.keys()].sort()).toEqual(["activacion", "activo", "firma"]);
  expect(byKey.get("activacion")?.id).toBe(observed.legacyId);
  expect(byKey.get("activacion")?.name).toBe("activación");
  expect(observed.names.get("activo")).toBe(byKey.get("activo")?.id);
  expect(observed.names.get("firma")).toBe(byKey.get("firma")?.id);
});

it.skipIf(skipped)("passes unmapped surfaces through normalized, without over-folding (S5d)", async () => {
  const stackId = await createStack();
  const rows = await inTransaction(async (tx) => {
    await admitEntities(tx, stackId, "denials", ["status", "estado", "Custom Entity"]);
    return await readEntities(tx, stackId);
  });
  expect(rows.map((row) => [row.name, row.identity_key])).toEqual([
    ["Custom Entity", "custom entity"],
    ["estado", "estado"],
    ["status", "status"],
  ]);
});

it.skipIf(skipped)("folds accents and case in keys while keeping accent display spelling (D5)", async () => {
  const stackId = await createStack();
  const rows = await inTransaction(async (tx) => {
    await admitEntities(tx, stackId, "display", [
      "Alpha",
      "José",
      "estado Activo",
      "Comité de Cambios",
      "Política de Retención",
    ]);
    return await readEntities(tx, stackId);
  });
  const byKey = new Map(rows.map((row) => [row.identity_key, row.name]));
  expect(rows).toHaveLength(5);
  expect(byKey.get("alpha")).toBe("Alpha");
  expect(byKey.get("jose")).toBe("José");
  expect(byKey.get("activo")).toBe("activo");
  expect(byKey.get("comite de cambios")).toBe("Comité de Cambios");
  expect(byKey.get("politica de retencion")).toBe("Política de Retención");
});

it.skipIf(skipped)("canonicalizes edge endpoints while keeping type and predicate verbatim (S5e)", async () => {
  const stackId = await createStack();
  const edges = await inTransaction(async (tx) => {
    const names = await admitEntities(tx, stackId, "edges", ["estado Activo", "Estado Inactivo"]);
    return await writeEdge(tx, stackId, names, "estado Activo", "Estado Inactivo");
  });
  expect(edges.entities.map((row) => row.name)).toEqual(["activo", "inactivo"]);
  expect(edges.outcome.written).toBe(1);
  expect(edges.rows).toEqual([
    { type: "RELATES_TO", predicate: "Deja sin efecto", source: "activo", target: "inactivo" },
  ]);
});

it.skipIf(skipped)("does not duplicate a legacy-key row when a canonicalizing re-ingest names it (D3)", async () => {
  const stackId = await createStack();
  const observed = await inTransaction(async (tx) => {
    const legacyDoc = await registerDocumentRow(tx, {
      stackId,
      source: `canonical-entity/${stackId}/legacy.md`,
      body: "legacy body",
      title: "legacy.md",
    });
    const legacy = await consolidateEntityRows(tx, stackId, legacyDoc, [
      { ...entityOf("Active"), identityKey: "active" },
    ]);
    const legacyId = legacy.get("activo");
    const names = await admitEntities(tx, stackId, "reingest", ["Active"]);
    return { legacyId, names, rows: await readEntities(tx, stackId) };
  });
  expect(observed.rows).toHaveLength(1);
  expect(observed.rows[0]?.id).toBe(observed.legacyId);
  expect(observed.rows[0]?.identity_key).toBe("active");
  expect(observed.names.get("activo")).toBe(observed.legacyId);
  expect(observed.names.has("active")).toBe(true);
});

it.skipIf(skipped)("is idempotent on a re-admission of the same canonicalizing extraction", async () => {
  const stackId = await createStack();
  const observed = await inTransaction(async (tx) => {
    const first = await admitEntities(tx, stackId, "same", ["estado Activo", "José"]);
    const before = await readEntities(tx, stackId);
    const second = await admitEntities(tx, stackId, "same", ["estado Activo", "José"]);
    const events = await tx.execute<{ count: number }>(sql`
      select count(*)::int as count from graph_events
      where stack_id = ${stackId} and event_type = 'NodeDeclared'
    `);
    return { first, second, before, after: await readEntities(tx, stackId), events };
  });
  expect(observed.after).toEqual(observed.before);
  expect([...observed.second.entries()]).toEqual([...observed.first.entries()]);
  expect(observed.events[0]?.count).toBe(2);
});

it.skipIf(skipped)("resolves edge endpoints in preserved case and accented display", async () => {
  const stackId = await createStack();
  const edges = await inTransaction(async (tx) => {
    const names = await admitEntities(tx, stackId, "case-edges", ["Alpha", "José"]);
    return await writeEdge(tx, stackId, names, "Alpha", "José");
  });
  expect(edges.entities.map((row) => [row.name, row.identity_key]).sort()).toEqual([
    ["Alpha", "alpha"],
    ["José", "jose"],
  ]);
  expect(edges.outcome.written).toBe(1);
  expect(edges.rows).toEqual([
    { type: "RELATES_TO", predicate: "Deja sin efecto", source: "Alpha", target: "José" },
  ]);
});

it.skipIf(skipped)("keeps canonicalEntityName(row.name) equal to identity_key over admitted rows (D2)", async () => {
  const stackId = await createStack();
  const rows = await inTransaction(async (tx) => {
    await admitEntities(tx, stackId, "invariant", [
      "Alpha",
      "Active",
      "José",
      "estado Activo",
      "Custom Entity",
      "activación",
      "status",
      "estado",
    ]);
    return await readEntities(tx, stackId);
  });
  expect(rows.filter((row) => canonicalEntityName(row.name) !== row.identity_key)).toEqual([]);
});

it.skipIf(skipped)("resolves legacy-named log nodes for edge endpoints under D4", async () => {
  const stackId = await createStack();
  const observed = await inTransaction(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const emitter = createKgEmitter(tx, stackId);
    for (const [name, identityKey] of [["Active", "active"], ["José", "josé"]] as const) {
      await emitter.emit({
        eventType: "NodeDeclared",
        identityKey,
        id: randomUUID(),
        name,
        type: "STATE",
        description: "",
        confidence: 0.7,
        properties: {},
        documentId: null,
        class: ACCEPTED_CLASS,
      });
    }
    const names = await admitEntities(tx, stackId, "legacy-log", ["Active", "José"]);
    return { names, ...(await writeEdge(tx, stackId, names, "Active", "José")) };
  });
  expect(observed.outcome.written).toBe(1);
  expect(observed.rows).toEqual([
    { type: "RELATES_TO", predicate: "Deja sin efecto", source: "Active", target: "José" },
  ]);
  expect(observed.entities.map((row) => [row.name, row.identity_key]).sort()).toEqual([
    ["Active", "active"],
    ["José", "josé"],
  ]);
  expect(observed.names.get("activo")).toBe(observed.entities.find((row) => row.name === "Active")?.id);
  expect(observed.names.get("jose")).toBe(observed.entities.find((row) => row.name === "José")?.id);
});
