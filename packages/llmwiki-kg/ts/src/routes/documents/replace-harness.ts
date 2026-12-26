/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-harness.ts
 * @description Shared fixtures for the `PUT /stacks/:stackId/documents/:documentId` suites: the app
 * wired to this process's pool, the upload that produces the target document, and the snapshots a
 * refusal is measured against.
 *
 * ## Why the app is built here and not through `documents-harness.buildApp()`
 *
 * The replacement route calls a provider (chunk embedding and extraction), so it opens its own
 * bounded transactions through `run` (S44) instead of holding one request transaction across the
 * call. `documents-harness.deps()` predates that seam and supplies only `wrap` + `apiKey`, so the
 * app under test is assembled here with the ONE extra collaborator bound to this process's pool.
 *
 * ## Why every snapshot reads the ROWS, not a count
 *
 * S2 says a refused replacement leaves the stored bytes, the `stack_documents` row, the chunks,
 * the projection and `graph_events` unchanged. A count cannot see a row rewritten in place, so the
 * snapshot the refusal cases compare is the full row set of each of those tables plus the SHA-256 of
 * the bytes at `storage_path`.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";
import { expect } from "vitest";

import {
  installFetchStub,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { computeSha256 } from "../../core/files.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
} from "../../core/document-consolidation.js";
import { readStackGraph } from "../../core/stack_graph.js";
import { createTransactionRunner } from "../../db.js";
import { createDocumentsRouter } from "../documents.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  database,
  deleteFixtureFiles,
  deleteFixtureRows,
  deps,
} from "../documents-harness.js";
import type { WikiSourceUpdate } from "./replace-wiki-source.js";

/** One edge a fixture declares: its two endpoint names and its folded type. */
export interface SeedEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
}

/** The URL under test. */
export function replaceUrl(stackId: string, documentId: string): string {
  return `/stacks/${stackId}/documents/${documentId}`;
}

/**
 * The app: the real documents router, with a bounded runner bound to this process's pool.
 *
 * The wiki-corpus collaborator is optional on purpose: omitting it exercises the router's own
 * default, which is the KG-only deployment whose schema has no wiki corpus at all.
 */
function replaceApp(wikiSourceUpdate?: WikiSourceUpdate): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(
    createDocumentsRouter({
      ...deps(),
      run: createTransactionRunner(database()),
      ...(wikiSourceUpdate === undefined ? {} : { wikiSourceUpdate }),
    }),
  );
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  return app;
}

/** An upload through the real route, handing back the stored id and path. */
export async function uploadVia(
  app: Express,
  stackId: string,
  body: string,
  filename: string,
): Promise<{ readonly id: string; readonly storagePath: string }> {
  const uploaded = await request(app)
    .post(`/stacks/${stackId}/documents`)
    .attach("file", Buffer.from(body), { filename, contentType: "text/plain" });
  if (uploaded.status !== 201) {
    throw new Error(`fixture upload answered ${String(uploaded.status)}`);
  }
  const id = String(uploaded.body["id"]);
  const rows = await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ storage_path: string }>(sql`
      select storage_path from stack_documents where id = ${id}::uuid
    `),
  );
  return { id, storagePath: rows[0]?.storage_path ?? "" };
}

/** The replacement request: `multipart/form-data` with one `file` field. */
export function putFile(
  app: Express,
  stackId: string,
  documentId: string,
  body: string | Buffer,
  filename: string,
): request.Test {
  return request(app)
    .put(replaceUrl(stackId, documentId))
    .attach("file", Buffer.isBuffer(body) ? body : Buffer.from(body), {
      filename,
      contentType: "text/plain",
    });
}

/** One stored document a replacement case aims at: its Stack, its id and its stored path. */
export interface StoredDocument {
  /** The Stack the document belongs to. */
  readonly stackId: string;
  /** The document's id. */
  readonly id: string;
  /** The `storage_path` the stored bytes live at. */
  readonly storagePath: string;
}

/**
 * Seeds one Class II source document row with one stored chunk, as a text ingest leaves it.
 *
 * @param stackId - The Stack that will own the document.
 * @param storagePath - The stored identity the document addresses its bytes by.
 * @param body - The document's source bytes; its trimmed text is the one stored chunk.
 * @returns The new document's id.
 */
export async function insertSourceDocument(
  stackId: string,
  storagePath: string,
  body: string,
): Promise<string> {
  const id = randomUUID();
  const hash = computeSha256(Buffer.from(body));
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${id}::uuid, ${stackId}, 'Guide', ${storagePath},
              ${Buffer.byteLength(body, "utf-8")}, ${hash})
    `);
    await tx.execute(sql`
      insert into document_chunks (document_id, stack_id, chunk_index, content, content_hash, token_count)
      values (${id}::uuid, ${stackId}, 0, ${body.trim()}, ${hash}, 3)
    `);
  });
  return id;
}

/** The whole stored world of one document, as every refusal case compares it. */
function worldOf(target: StoredDocument): Promise<Record<string, unknown>> {
  return snapshot(target.stackId, target.id, target.storagePath);
}

/**
 * The accepted-replacement case: `body` uploaded as `filename` answers `200` with the exact
 * replacement body, `documentId` named and `sourceHash` over the new bytes (S4).
 *
 * @param app - The app under test.
 * @param target - The document the request aims at.
 * @param body - The replacement bytes to upload.
 * @param filename - The uploaded filename; its extension must match the stored one.
 */
export async function expectAcceptedReplacement(
  app: Express,
  target: StoredDocument,
  body: string,
  filename: string,
): Promise<void> {
  const response = await putFile(app, target.stackId, target.id, body, filename);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    documentId: target.id,
    sourceHash: computeSha256(Buffer.from(body)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "not_linked",
  });
}

/**
 * The validation refusal a replacement request carrying NO `file` field answers: `422 invalid_file`,
 * with the whole stored world of `target` byte-for-byte unchanged (S4).
 *
 * @param app - The app under test.
 * @param target - The document the request aims at.
 */
export async function expectMissingFileRefusal(
  app: Express,
  target: StoredDocument,
): Promise<void> {
  const before = await worldOf(target);
  const response = await request(app).put(replaceUrl(target.stackId, target.id));
  const refusal = { detail: "Field required", code: "invalid_file" };
  expect(response.status).toBe(422);
  expect(response.body).toEqual(refusal);
  expect(await worldOf(target)).toEqual(before);
}

/**
 * Declares a graph through the SHIPPED write path, as a compile would.
 *
 * @param stackId - The Stack the rows belong to.
 * @param documentId - The document those rows are attributed to.
 * @param nodes - Entity names this document states.
 * @param edges - Relationships this document states.
 */
export async function seedGraph(
  stackId: string,
  documentId: string,
  nodes: readonly string[],
  edges: readonly SeedEdge[],
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    const names = await consolidateEntityRows(
      tx,
      stackId,
      documentId,
      nodes.map((name) => ({
        name,
        type: "concept",
        description: "",
        confidence: 0.7,
        sourceChunkIndices: [],
      })),
    );
    await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      edges.map((edge) => ({
        fromEntityName: edge.from,
        toEntityName: edge.to,
        type: edge.type,
        description: "",
        confidence: 0.7,
        sourceChunkIndices: [],
      })),
      names,
    );
  });
}

/**
 * Every row of one tenant-scoped read the snapshot compares, read under its own binding.
 *
 * The array is copied out of drizzle's `RowList` because a `RowList` is not a plain array: its
 * element type is `Assume<T, Row>`, which no caller can name. Reading through `readonly T[]` keeps
 * the row shape at the call site; this is a TEST fixture, never a production reader.
 */
export async function tenantRows<T extends Record<string, unknown>>(
  stackId: string,
  query: SQL,
): Promise<readonly T[]> {
  const rows = await withFixtureTenant(database(), { stackId }, (tx) => tx.execute<T>(query));
  const copied: T[] = [];
  for (const row of rows) copied.push(row as T);
  return copied;
}

/** The SHA-256 of the bytes at `storage_path`, so a refused write is visible on disk too. */
export async function fileHash(storagePath: string): Promise<string> {
  const bytes = await readFile(resolve(process.cwd(), storagePath));
  return computeSha256(bytes);
}

/** One `wiki.source_documents` row, as the corpus bridge's predictions read it. */
export type WikiCorpusRow = {
  readonly source_identity: string;
  readonly title: string;
  readonly filename: string;
  readonly content: string;
  readonly content_hash: string;
  readonly size_bytes: number;
  readonly changed_at: string;
  readonly retracted_at: string | null;
};

/** Every wiki corpus row of the Stack, ordered by identity: the corpus a compile reads. */
export async function wikiRows(stackId: string): Promise<readonly WikiCorpusRow[]> {
  const rows = await tenantRows<WikiCorpusRow>(
    stackId,
    sql`
      select source_identity, title, filename, content, content_hash, size_bytes,
             changed_at::text as changed_at, retracted_at::text as retracted_at
      from wiki.source_documents where stack_id = ${stackId}
      order by source_identity
    `,
  );
  return rows.map((row) => ({ ...row }));
}

/** The `stack_documents` rows of the Stack, as the refusal snapshot compares them. */
async function documentSnapshotRows(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await tenantRows(stackId, sql`
    select id, stack_id, filename, storage_path, size_bytes, content_type,
           source_hash, truncated, original_length, ingested_at::text as ingested_at,
           forgotten_at::text as forgotten_at, superseded_at::text as superseded_at,
           superseded_by, audit
    from stack_documents where stack_id = ${stackId}
    order by id
  `);
}

/** The `document_chunks` rows of the Stack, as the refusal snapshot compares them. */
async function chunkSnapshotRows(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await tenantRows(stackId, sql`
    select document_id, chunk_index, content, content_hash, token_count
    from document_chunks where stack_id = ${stackId}
    order by document_id, chunk_index
  `);
}

/** The entity rows of the Stack, as the refusal snapshot compares them. */
async function entitySnapshotRows(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await tenantRows(stackId, sql`
    select identity_key, name, retired_at::text as retired_at, confidence
    from ontology_entities where stack_id = ${stackId} order by identity_key
  `);
}

/** The event-log rows of the Stack, as the refusal snapshot compares them. */
async function eventSnapshotRows(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await tenantRows(stackId, sql`
    select seq, event_type, payload from graph_events
    where stack_id = ${stackId} order by seq
  `);
}

/**
 * Everything a refused replacement must leave byte-for-byte unchanged.
 *
 * @param stackId - The Stack whose rows are read.
 * @param documentId - The document the snapshot centres on.
 * @param storagePath - The stored bytes of that document.
 * @returns The document row, its chunks, the projection, the log, the wiki corpus and the file hash.
 */
export async function snapshot(
  stackId: string,
  documentId: string,
  storagePath: string,
): Promise<Record<string, unknown>> {
  return {
    documentId,
    doc: await documentSnapshotRows(stackId),
    chunks: await chunkSnapshotRows(stackId),
    entities: await entitySnapshotRows(stackId),
    relations: await edgeRows(stackId),
    events: await eventSnapshotRows(stackId),
    wikiSources: await wikiRows(stackId),
    fileHash: await fileHash(storagePath),
  };
}

/** The graph rows with their two endpoint identity keys and their retirement mark. */
export async function edgeRows(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await tenantRows(stackId, sql`
    select source.identity_key as "from", target.identity_key as "to",
           edge.type, edge.polarity, edge.modality,
           (edge.retired_at is not null) as retired
    from ontology_relationships edge
    join ontology_entities source on source.id = edge.from_entity_id
    join ontology_entities target on target.id = edge.to_entity_id
    where edge.stack_id = ${stackId}
    order by "from", "to", edge.type, edge.polarity nulls first, edge.modality nulls first
  `);
}

/** One stored attribution row, as the "detach versus retire" question reads it. */
export interface AttributionRow {
  readonly documentId: string;
  readonly subject: string;
  readonly detached: boolean;
}

/** Every edge attribution of the Stack, ordered so a comparison is deterministic. */
export async function edgeAttributions(stackId: string): Promise<readonly AttributionRow[]> {
  const rows = await tenantRows<{
    document_id: string;
    subject: string;
    detached: boolean;
  }>(
    stackId,
    sql`
      select support.document_id::text as document_id,
             source.identity_key || '->' || target.identity_key || ' ' || edge.type as subject,
             (support.detached_at is not null) as detached
      from relationship_source_documents support
      join ontology_relationships edge on edge.id = support.relationship_id
      join ontology_entities source on source.id = edge.from_entity_id
      join ontology_entities target on target.id = edge.to_entity_id
      where support.stack_id = ${stackId}
      order by subject, support.document_id
    `,
  );
  return rows.map((row) => ({
    documentId: row.document_id,
    subject: row.subject,
    detached: row.detached,
  }));
}

/**
 * What a caller is SERVED, as `node:<label>` / `edge:<from>-><to> <type>` entries.
 *
 * `readStackGraph` is the public served read and it splices the retirement filter, so a retired row
 * is ABSENT here while its row is still stored. One flat list rather than two: a case asks whether
 * a subject is served, and the prefix says which kind it is.
 *
 * @param stackId - The Stack to read.
 * @returns The served nodes and edges, in the read's own order.
 */
export async function servedLabels(stackId: string): Promise<readonly string[]> {
  return await withFixtureTenant(database(), { stackId }, async (tx) => {
    const graph = await readStackGraph(tx, { stackId, minConfidence: 0, limit: 50 });
    if (!graph.ok) throw new Error(`readStackGraph refused: ${graph.error.body.detail}`);
    const label = new Map(graph.value.nodes.map((row) => [row.id, row.label]));
    const nodes = graph.value.nodes.map((row) => `node:${row.label}`);
    const edges = graph.value.edges.map(
      (row) =>
        `edge:${label.get(row.source) ?? "?"}->${label.get(row.target) ?? "?"} ${row.type}`,
    );
    return [...nodes, ...edges];
  });
}

/** Builds a clean world for one case: fixture rows deleted, the app built, the fetch stub on. */
export async function freshReplaceApp(wikiSourceUpdate?: WikiSourceUpdate): Promise<Express> {
  await deleteFixtureRows();
  installFetchStub();
  return replaceApp(wikiSourceUpdate);
}

/** Undoes {@link freshReplaceApp}: the stub off, then the fixture rows and files removed. */
export async function cleanReplaceSuite(): Promise<void> {
  uninstallFetchStub();
  await deleteFixtureRows();
  await deleteFixtureFiles();
}

/** The `stack_documents` row for one document, with the columns S2 calls content-derived. */
export async function documentRow(
  stackId: string,
  documentId: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await tenantRows(stackId, sql`
    select id, filename, storage_path, size_bytes, content_type,
           source_hash, truncated, original_length, superseded_at::text as superseded_at
    from stack_documents where id = ${documentId}::uuid
  `);
  return rows[0];
}

/** Every chunk row of one document, by index. */
export async function chunkRows(
  stackId: string,
  documentId: string,
): Promise<readonly { readonly chunk_index: number; readonly content: string }[]> {
  return await tenantRows<{ chunk_index: number; content: string }>(
    stackId,
    sql`
      select chunk_index, content from document_chunks
      where document_id = ${documentId}::uuid order by chunk_index
    `,
  );
}

/** One node row, as the reconciliation reads it: its identity key and its retirement mark. */
export interface NodeRow {
  readonly identityKey: string;
  readonly retired: boolean;
}

/** Every entity row of the Stack, ordered by identity key. */
export async function nodeRows(stackId: string): Promise<readonly NodeRow[]> {
  const rows = await tenantRows<{ identity_key: string; retired: boolean }>(
    stackId,
    sql`
      select identity_key, (retired_at is not null) as retired
      from ontology_entities where stack_id = ${stackId} order by identity_key
    `,
  );
  return rows.map((row) => ({ identityKey: row.identity_key, retired: row.retired }));
}

/**
 * One stored retirement event of the log.
 *
 * A type alias rather than an interface, because `execute`'s row type constraint only an object
 * type satisfies: an interface carries no implicit index signature.
 */
export type RetirementEvent = {
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
};

/** Every `NodeRetired` / `EdgeRetired` the Stack's log holds, in registration order. */
export async function retirementEvents(stackId: string): Promise<readonly RetirementEvent[]> {
  return await tenantRows<RetirementEvent>(
    stackId,
    sql`
      select event_type as "eventType", payload
      from public.graph_events
      where stack_id = ${stackId} and event_type in ('NodeRetired', 'EdgeRetired')
      order by seq
    `,
  );
}

/** Every entity attribution of the Stack, ordered so a comparison is deterministic. */
export async function nodeAttributions(stackId: string): Promise<readonly AttributionRow[]> {
  const rows = await tenantRows<{
    document_id: string;
    subject: string;
    detached: boolean;
  }>(
    stackId,
    sql`
      select support.document_id::text as document_id,
             entity.identity_key as subject,
             (support.detached_at is not null) as detached
      from entity_source_documents support
      join ontology_entities entity on entity.id = support.entity_id
      where support.stack_id = ${stackId}
      order by subject, support.document_id
    `,
  );
  return rows.map((row) => ({
    documentId: row.document_id,
    subject: row.subject,
    detached: row.detached,
  }));
}
