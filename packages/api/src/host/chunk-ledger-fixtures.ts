/**
 * @file packages/api/src/host/chunk-ledger-fixtures.ts
 * @description What the three chunk-ledger suites share: the environment that has to be in place
 * before any KG or wiki module is imported, the prose and the answer every case extracts, and one
 * request shape per door.
 *
 * ## Why the environment is a module and not a `vi.hoisted` block per suite
 *
 * Both facts installed below are parsed from `process.env` ONCE, when the module that reads them is
 * first evaluated: `LLMWIKI_DIMENSIONS` decides whether the graph dimension runs at all, and
 * `AKS_API_KEY` decides whether the KG routers are guarded or fail OPEN. A suite that learned the
 * second one late would not fail loudly — it would silently PASS the refusal probe it exists to
 * provide, because the open server answers instead of refusing, which is the same failure shape
 * E7's incident had. `vi.hoisted` is early enough per suite but cannot call into a shared module: it
 * is hoisted ABOVE the imports, so an imported binding it named would not be initialised yet.
 * Assigning at the top of a module and importing that module before anything else IS equivalent —
 * the house already relies on exactly that in `test/dimensions/kg-runtime-provider-env.ts` — and the
 * ordering it depends on is ESM evaluation of the import graph, not a hope about hoisting.
 *
 * That is also why this module imports nothing but `node:` builtins and types: a static import here
 * would be evaluated BEFORE the assignments below and would defeat them. The seams that pull in
 * `@repo/wiki`, the host server and the KG config are loaded inside the functions that need them,
 * where the environment is already installed.
 *
 * ## Why the boot, the re-arm and the wire are one definition each
 *
 * The three suites differ in two things only — which files the scratch project holds and what the
 * extraction double answers — and that difference is a parameter here. The wire is a factory over
 * the same listener because the doors differ in their credential and nothing else: door 1 has none
 * (its only one is the viewer origin policy) while door 2 and the scoping case present the KG api
 * key, so the key is the one argument a call can get wrong and a `401` makes that visible.
 */
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { expect } from "vitest";
import type { HostWorld, WireAnswer } from "./retraction-harness.js";

/** The key every keyed door presents; configured here, before any KG module is evaluated. */
export const LEDGER_API_KEY = "kg-chunk-ledger-fixtures-key";

process.env["AKS_API_KEY"] = LEDGER_API_KEY;
// The dimension switch defaults to `wiki` alone, so a run that did not name the graph dimension
// would write no graph rows: the empty graph would then be the fixture's fault, not the fix's.
process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
delete process.env["TYPESAFE_API_KEY"];

/** The REAL `fetch`, taken before any provider double replaces the global. */
const WIRE_FETCH = globalThis.fetch;

/** The prose every case ingests; its bytes are irrelevant, the answer below fills the graph. */
export const NOTE_BODY = "El informe cita la norma anterior. El auditor revisa el informe.\n";

/** What the extraction double answers: the entity and the relationship a removal must retire. */
export const NOTE_ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "cita" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [{ type: "role", name: "auditor" }],
};

/** How many answers a case queues: a compiling ingest makes more than one chat call. */
export const NOTE_REPEATS = 12;

/** The concept the owner-closure seam is doubled with, so a compile never reaches a provider. */
const ENTITY_LABEL = "Informe";

/** The graph payload a graph view draws, as the public read answers it. */
export interface GraphPayload {
  /** Nodes this response carries. */
  readonly node_count: number;
  /** Edges this response carries. */
  readonly edge_count: number;
  /** The drawable nodes. */
  readonly nodes: readonly { readonly label: string }[];
  /** The drawable edges. */
  readonly edges: readonly unknown[];
}

/** A booted world, the files it holds and the ledger identity of the FIRST one. */
export interface LedgerWorld extends HostWorld {
  /** Every source file the boot wrote, keyed by the name the case gave it. */
  readonly paths: Readonly<Record<string, string>>;
  /** The `source` identity the ledger records for the first file — its absolute path. */
  readonly source: string;
}

/** The addressable half of a world, which every request below needs and nothing more. */
type Addressable = Pick<HostWorld, "origin" | "stackId">;

/** POST one ingest body, ordinary or `retract: true`, and answer its status with its body. */
async function postIngest(
  world: Addressable,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The Stack's graph, read through the payload a graph view draws. */
async function graphOf(world: Addressable, apiKey?: string): Promise<GraphPayload> {
  const res = await WIRE_FETCH(`${world.origin}/domain/kg/stacks/${world.stackId}/graph`, {
    headers: apiKey === undefined ? {} : { "x-api-key": apiKey },
  });
  return (await res.json()) as GraphPayload;
}

/** The Stack's document listing, as the KG read route answers it. */
async function documentsOf(
  world: Addressable,
  apiKey: string,
): Promise<readonly Record<string, unknown>[]> {
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/documents`, {
    headers: { "x-api-key": apiKey },
  });
  return (await res.json()) as readonly Record<string, unknown>[];
}

/** DELETE one document row, with or without the credential the route demands. */
async function deleteDocument(
  world: Addressable,
  docId: string,
  apiKey?: string,
): Promise<{ readonly status: number; readonly text: string }> {
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/documents/${docId}`, {
    method: "DELETE",
    headers: apiKey === undefined ? {} : { "x-api-key": apiKey },
  });
  return { status: res.status, text: await res.text() };
}

/** POST the whole-stack KG compile, carrying the credential its door demands. */
async function compileKg(world: Addressable, apiKey: string): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/compile-kg`, {
    method: "POST",
    headers: { "x-api-key": apiKey },
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** POST one document's KG compile, carrying the credential its door demands. */
async function compileDocument(
  world: Addressable,
  docId: string,
  apiKey: string,
): Promise<WireAnswer> {
  const res = await WIRE_FETCH(
    `${world.origin}/stacks/${world.stackId}/documents/${docId}/compile`,
    { method: "POST", headers: { "x-api-key": apiKey } },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** One request shape per door, over one listener, carrying the credential that door demands. */
export interface LedgerWire {
  /** POST one ingest body, ordinary or `retract: true`. */
  postIngest(
    world: Addressable,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<WireAnswer>;
  /** The Stack's graph, read through the payload a graph view draws. */
  graphOf(world: Addressable, apiKey?: string): Promise<GraphPayload>;
  /** The Stack's document listing, as the KG read route answers it. */
  documentsOf(world: Addressable, apiKey: string): Promise<readonly Record<string, unknown>[]>;
  /** DELETE one document row, with or without the credential. */
  deleteDocument(
    world: Addressable,
    docId: string,
    apiKey?: string,
  ): Promise<{ readonly status: number; readonly text: string }>;
  /** POST the whole-stack KG compile for the world's Stack. */
  compileKg(world: Addressable, apiKey: string): Promise<WireAnswer>;
  /** POST one document's KG compile. */
  compileDocument(world: Addressable, docId: string, apiKey: string): Promise<WireAnswer>;
}

/** The suite's wire: one definition of every request a door makes. */
export function createLedgerWire(): LedgerWire {
  return { postIngest, graphOf, documentsOf, deleteDocument, compileKg, compileDocument };
}

/**
 * Boot a bound host over a scratch project holding `files`, with both provider seams doubled.
 *
 * @param prefix - Prefix of the scratch root's name, so a leaked root names its suite.
 * @param files - File name to body; every file is a source the chunk ledger can key.
 * @param answer - What the extraction double answers, queued once per chat call.
 * @param repeats - How many answers to queue.
 * @returns The world, the absolute path of every file, and the first one's ledger identity.
 */
export async function bootLedgerWorld(
  prefix: string,
  files: Readonly<Record<string, string>>,
  answer: unknown,
  repeats: number,
): Promise<LedgerWorld> {
  const { startRetractionHost } = await import("./retraction-harness.js");
  const { installFetchStub, setToolResponse } = await import(
    "../../../llmwiki-kg/ts/src/core/extraction-harness.js"
  );
  const { conceptResponse, stubOwnerClosureProvider } = await import(
    "../../../../test/fixtures/owner-closure-provider.js"
  );
  const world = await startRetractionHost(prefix, async (root) => {
    for (const [name, body] of Object.entries(files)) {
      await writeFile(path.join(root, name), body, "utf-8");
    }
    installFetchStub();
    setToolResponse(Array.from({ length: repeats }, () => answer));
    stubOwnerClosureProvider(() => conceptResponse(ENTITY_LABEL));
  });
  const paths: Record<string, string> = {};
  for (const name of Object.keys(files)) paths[name] = path.join(world.root, name);
  return { ...world, paths, source: Object.values(paths)[0] ?? "" };
}

/** A world that has already ingested its first source, and the ledger rows that ingest left. */
export interface IngestedWorld {
  /** The world, ready for the case to remove something from. */
  readonly world: LedgerWorld;
  /** The ledger rows the first source held after the ingest — asserted non-zero here. */
  readonly recorded: number;
}

/**
 * Boot a world and ingest its FIRST source, so a case starts from a compiled source.
 *
 * The ingest's status and the ledger count are asserted HERE rather than in each case: they are
 * the precondition every case shares, and a zero count would make the "nothing was deleted"
 * assertion that follows meaningless — the same number a broken probe would answer.
 *
 * @param prefix - Prefix of the scratch root's name, so a leaked root names its suite.
 * @param files - File name to body; every file is a source the chunk ledger can key.
 * @param answer - What the extraction double answers, queued once per chat call.
 * @param repeats - How many answers to queue.
 * @returns The world and the first source's recorded ledger count.
 */
export async function bootIngestedWorld(
  prefix: string,
  files: Readonly<Record<string, string>>,
  answer: unknown,
  repeats: number,
): Promise<IngestedWorld> {
  const world = await bootLedgerWorld(prefix, files, answer, repeats);
  expect((await postIngest(world, { source: world.source })).status).toBe(200);
  const { extractedHashCount } = await import("./chunk-ledger-probe.js");
  const recorded = await extractedHashCount(world.stackId, world.source);
  expect(recorded).toBeGreaterThan(0);
  return { world, recorded };
}

/**
 * Read the Stack's graph and assert it carries nodes, which is what a graph view needs to draw.
 *
 * @param world - The world to read.
 * @param apiKey - Value for `X-API-Key`; omitted for a door whose read demands no credential.
 * @returns The graph payload, so the case can assert what changed since.
 */
export async function graphWithNodes(
  world: Addressable,
  apiKey?: string,
): Promise<GraphPayload> {
  const graph = await graphOf(world, apiKey);
  expect(graph.node_count).toBeGreaterThan(0);
  expect(graph.edges.length).toBeGreaterThan(0);
  return graph;
}

/** Replace the extraction double's queue, so a later phase is answered by ITS own graph. */
export async function armExtraction(answers: readonly unknown[]): Promise<void> {
  const { installFetchStub, setToolResponse, uninstallFetchStub } = await import(
    "../../../llmwiki-kg/ts/src/core/extraction-harness.js"
  );
  uninstallFetchStub();
  installFetchStub();
  setToolResponse(answers);
}

/** Replace the extraction double's queue with one answer repeated, as a re-ingest needs. */
export async function rearmLedgerExtraction(answer: unknown, repeats: number): Promise<void> {
  await armExtraction(Array.from({ length: repeats }, () => answer));
}

/** Uninstall the provider doubles, then release every host and scratch root a case left. */
export async function cleanupLedgerWorlds(): Promise<void> {
  const { uninstallFetchStub } = await import(
    "../../../llmwiki-kg/ts/src/core/extraction-harness.js"
  );
  const { cleanupRetractionHosts } = await import("./retraction-harness.js");
  uninstallFetchStub();
  await cleanupRetractionHosts();
}

/** One `document_chunks` row as the heal suites compare it, embedding rendered as text. */
export interface PersistedChunk {
  readonly chunkIndex: number;
  readonly content: string;
  readonly contentHash: string;
  readonly tokenCount: number | null;
  readonly chunkerStrategy: string;
  readonly embedding: string | null;
}

/** Opens the fixture database, runs one transaction bound to `stackId`, and closes the handle. */
async function onTenant(stackId: string, work: (tx: DatabaseHandle) => Promise<void>): Promise<void> {
  const { withDatabase } = await import("./retraction-harness.js");
  await withDatabase((db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
      await work(tx);
    }),
  );
}

/** Every live document id of a Stack, in the compile's listed order. */
export async function liveDocumentIds(stackId: string): Promise<readonly string[]> {
  const { withDatabase } = await import("./retraction-harness.js");
  const rows = await withDatabase((db) =>
    db.execute<{ id: string }>(sql`
      select id from stack_documents
      where stack_id = ${stackId} and forgotten_at is null and superseded_at is null
      order by ingested_at, id
    `),
  );
  return rows.map((row) => row.id);
}

/** The chunk columns a heal must recreate for one document, ordered by `chunk_index`. */
export async function persistedChunksOf(
  stackId: string,
  documentId: string,
): Promise<readonly PersistedChunk[]> {
  const { withDatabase } = await import("./retraction-harness.js");
  const rows = await withDatabase((db) =>
    db.execute<Record<string, unknown>>(sql`
      select chunk_index, content, content_hash, token_count, chunker_strategy,
             embedding::text as embedding
      from document_chunks
      where stack_id = ${stackId} and document_id = ${documentId}
      order by chunk_index
    `),
  );
  return rows.map((row) => ({
    chunkIndex: Number(row["chunk_index"]),
    content: String(row["content"]),
    contentHash: String(row["content_hash"]),
    tokenCount: row["token_count"] === null ? null : Number(row["token_count"]),
    chunkerStrategy: String(row["chunker_strategy"]),
    embedding: row["embedding"] === null ? null : String(row["embedding"]),
  }));
}

/** Deletes every chunk row of one document, manufacturing a legacy document. */
export async function removeChunkRows(stackId: string, documentId: string): Promise<void> {
  await onTenant(stackId, async (tx) => {
    await tx.execute(sql`
      delete from document_chunks where stack_id = ${stackId} and document_id = ${documentId}
    `);
  });
}

/** Inserts a live document row that has no wiki corpus row and no chunk rows. */
export async function insertSourcelessDocument(stackId: string): Promise<string> {
  const id = randomUUID();
  await onTenant(stackId, async (tx) => {
    await tx.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${id}, ${stackId}, 'orphan.txt', ${`uploads/${stackId}/${id}.txt`}, 12, ${randomUUID()})
    `);
  });
  return id;
}

/** Declares a Stack ontology, so an absent `ontology_contract` resolves to `open`. */
export async function declareWorldOntology(stackId: string, relation: string): Promise<void> {
  await onTenant(stackId, async (tx) => {
    await tx.execute(sql`
      update stacks set ontology = jsonb_build_object(
        'entityTypes', jsonb_build_array('DOCUMENTO'),
        'relationshipTypes', jsonb_build_array(${relation}::text)
      ) where id = ${stackId}
    `);
  });
}
