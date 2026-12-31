/**
 * @file packages/llmwiki-kg/ts/src/core/chunk-extraction-cache-test-fixtures.ts
 * @description Shared fixture values and catalog readers for the L2 chunk extraction cache suites:
 * one multi-chunk body and its per-chunk answers (an entity spanning two chunks, a relationship
 * carrying predicate and force, a standalone entity, a declared ontology and a rejected triplet),
 * a chunk-content-aware responder queue, and the normalized graph/event/ledger readers the
 * differential and snapshot assertions compare.
 *
 * Fixtures only: nothing here asserts a claim about the code under test.
 */
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { Database } from "../db.js";
import { splitText } from "./chunking.js";
import { chatResponses, toolCallResponse } from "./extraction-harness.js";

/** The declared ontology every cache fixture Stack carries. */
const CACHE_DECLARED_ONTOLOGY = {
  entityTypes: ["DOCUMENTO", "POLITICA", "ROL", "INFORME"],
  relationshipTypes: ["CITA", "DEJA_SIN_EFECTO"],
};

/** Prose that the host chunker turns into three stored chunks. */
export const CACHE_BODY =
  "El informe cita la politica de retencion. El auditor revisa el informe. ".repeat(120);

/**
 * Three per-chunk extraction answers:
 * - chunk 0: a triplet, a standalone entity, and the entity `informe`;
 * - chunk 1: `informe` again (spanning two chunks) with predicate, force and another object;
 * - chunk 2: an undeclared relation (`resume`), which the enforced contract rejects.
 */
const CACHE_ANSWERS: readonly unknown[] = [
  {
    triplets: [
      {
        subject: { type: "documento", name: "informe" },
        relation: { type: "cita", polarity: "positive", modality: "asserted" },
        object: { type: "politica", name: "politica de retencion" },
      },
    ],
    entities: [{ type: "rol", name: "coordinador" }],
  },
  {
    triplets: [
      {
        subject: { type: "documento", name: "informe" },
        relation: { type: "deja sin efecto", polarity: "negative", modality: "prohibited" },
        object: { type: "politica", name: "politica de borrado" },
      },
    ],
    entities: [],
  },
  {
    triplets: [
      {
        subject: { type: "documento", name: "manual" },
        relation: { type: "resume", polarity: "positive", modality: "asserted" },
        object: { type: "politica", name: "politica anterior" },
      },
    ],
    entities: [],
  },
];

/** One chunk's answer, with an empty envelope beyond the fixture's three chunks. */
export function cacheAnswerFor(chunkIndex: number): unknown {
  return CACHE_ANSWERS[chunkIndex] ?? { triplets: [], entities: [] };
}

/** The prompt text of one recorded chat-completions request body. */
function promptText(body: Record<string, unknown>): string {
  const messages = body["messages"] as Array<{ readonly content?: string }> | undefined;
  return messages?.[0]?.content ?? "";
}

/** The fixture body's chunks, in the order the host chunker produces them. */
const CACHE_CHUNKS = splitText(CACHE_BODY);

/** The node text the final `-------` separators wrap in one rendered prompt. */
function nodeTextOfPrompt(prompt: string): string {
  const separator = "\n-------\n";
  if (!prompt.endsWith(separator)) return "";
  const beforeTail = prompt.slice(0, prompt.length - separator.length);
  const openAt = beforeTail.lastIndexOf(separator);
  return openAt === -1 ? "" : beforeTail.slice(openAt + separator.length);
}

/**
 * The index of the fixture chunk whose exact body a prompt carries, or the call slot when the body
 * is an edited fixture chunk. The prompt no longer names a chunk position, so the responder
 * follows the body it sees (an edited body has no fixture index and falls back to extraction order).
 */
function chunkIndexOfPrompt(prompt: string, slot: number): number {
  const node = nodeTextOfPrompt(prompt);
  const contentAt = node.indexOf("\n\n");
  const body = contentAt === -1 ? node : node.slice(contentAt + 2);
  const index = CACHE_CHUNKS.indexOf(body);
  return index === -1 ? slot : index;
}

/**
 * Queues `count` chat responders that answer by the fixture chunk body the request prompt carries,
 * so the stub's answer follows the chunk rather than the call order.
 *
 * @param count - How many extraction requests the run is expected to make.
 * @param answerFor - Per-chunk answer selector; defaults to {@link cacheAnswerFor}.
 */
export function queueCacheChunkResponders(
  count: number,
  answerFor: (chunkIndex: number) => unknown = cacheAnswerFor,
): void {
  for (let slot = 0; slot < count; slot += 1) {
    chatResponses.push((body) =>
      toolCallResponse(answerFor(chunkIndexOfPrompt(promptText(body), slot))),
    );
  }
}

/** Stores the declared cache fixture ontology on one Stack's row. */
export async function declareCacheOntologyOn(tx: Database, stackId: string): Promise<void> {
  await tx.execute(sql`
    update stacks set ontology = ${JSON.stringify(CACHE_DECLARED_ONTOLOGY)}::jsonb
    where id = ${stackId}
  `);
}

/** One `chunk_extractions` row as the cache assertions read it. */
export type CacheRow = {
  readonly content_hash: string;
  readonly model_version: string;
  readonly prompt_version: string;
  readonly ontology_version: string;
  readonly raw: unknown;
  readonly cached_at: string;
};

/** Every cache row of one Stack, ordered deterministically. */
export async function cacheRowsOn(tx: Database, stackId: string): Promise<CacheRow[]> {
  const rows = await tx.execute<CacheRow>(sql`
    select content_hash, model_version, prompt_version, ontology_version,
           raw, cached_at::text as cached_at
    from chunk_extractions where stack_id = ${stackId}
    order by content_hash, model_version, prompt_version, ontology_version
  `);
  return [...rows];
}

/** One ledger row's comparison columns. */
export type LedgerRowOn = {
  readonly chunks_hash: string;
  readonly model_version: string;
  readonly prompt_version: string;
  readonly ontology_version: string;
  readonly compiled_at: string;
};

/** Every ledger row of one Stack (optionally one document), ordered deterministically. */
export async function ledgerRowsOn(
  tx: Database,
  stackId: string,
  documentId?: string,
): Promise<LedgerRowOn[]> {
  const documentFilter = documentId === undefined ? sql`` : sql`and document_id = ${documentId}`;
  const rows = await tx.execute<LedgerRowOn>(sql`
    select chunks_hash, model_version, prompt_version, ontology_version,
           compiled_at::text as compiled_at
    from kg_document_compiles where stack_id = ${stackId} ${documentFilter}
    order by compiled_at, id
  `);
  return [...rows];
}

/** UUID-shaped strings, replaced so two Stacks' rows compare semantically. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes ids and timestamps in a row list and sorts it, so two Stacks' rows compare semantically.
 *
 * @param rows - The rows to normalize.
 * @returns The normalized rows in a deterministic order.
 */
export function normalizeRows(rows: readonly Record<string, unknown>[]): unknown[] {
  const text = JSON.stringify(rows);
  const parsed: unknown = JSON.parse(
    text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
      .replace(/"[0-9]{4}-[0-9]{2}-[0-9]{2}T[^"]*"/g, '"<ts>"'),
  );
  return (parsed as unknown[]).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
}

/** Rewrites one stored chunk's content and content hash in place. */
export async function rewriteChunkOn(
  tx: Database,
  stackId: string,
  documentId: string,
  chunkIndex: number,
  content: string,
): Promise<void> {
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  await tx.execute(sql`
    update document_chunks set content = ${content}, content_hash = ${hash}
    where stack_id = ${stackId} and document_id = ${documentId} and chunk_index = ${chunkIndex}
  `);
}

/** Replaces one chunk's cached raw payload with an arbitrary value, for the malformed-row cases. */
export async function corruptCacheRawOn(
  tx: Database,
  stackId: string,
  contentHash: string,
  raw: unknown,
): Promise<void> {
  await tx.execute(sql`
    update chunk_extractions set raw = ${JSON.stringify(raw)}::jsonb
    where stack_id = ${stackId} and content_hash = ${contentHash}
  `);
}

/** Deletes the L1 ledger row of one document, making the next run an L1 miss with a warm L2. */
export async function deleteLedgerOn(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<void> {
  await tx.execute(sql`
    delete from kg_document_compiles
    where stack_id = ${stackId} and document_id = ${documentId}
  `);
}

/** Renames a Stack, which moves the `stack_name` ingredient of the prompt version. */
export async function renameStackOn(tx: Database, stackId: string, name: string): Promise<void> {
  await tx.execute(sql`update stacks set name = ${name} where id = ${stackId}`);
}

/** Stores a different valid ontology declaration on the Stack's row. */
export async function declareOtherCacheOntologyOn(tx: Database, stackId: string): Promise<void> {
  const ontology = {
    entityTypes: ["DOCUMENTO", "POLITICA", "ROL", "INFORME", "ACTA"],
    relationshipTypes: ["CITA", "DEJA_SIN_EFECTO"],
  };
  await tx.execute(sql`
    update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${stackId}
  `);
}

/** The semantic graph projection of one Stack, free of row ids and clocks. */
export async function normalizedGraphOn(
  tx: Database,
  stackId: string,
): Promise<{
  readonly entities: readonly Record<string, unknown>[];
  readonly relationships: readonly Record<string, unknown>[];
  readonly evidence: number;
  readonly sourceDocuments: number;
}> {
  const entities = await tx.execute<Record<string, unknown>>(sql`
    select name, type, description, confidence::text as confidence,
           ontology_verdict, ontology_rejection_reason, ontology_offending_type
    from ontology_entities where stack_id = ${stackId}
    order by name, type
  `);
  const relationships = await tx.execute<Record<string, unknown>>(sql`
    select from_entity.name as from_name, to_entity.name as to_name,
           rel.type, rel.predicate, rel.polarity, rel.modality,
           rel.confidence::text as confidence,
           rel.ontology_verdict, rel.ontology_rejection_reason, rel.ontology_offending_type
    from ontology_relationships rel
    join ontology_entities from_entity on from_entity.id = rel.from_entity_id
    join ontology_entities to_entity on to_entity.id = rel.to_entity_id
    where rel.stack_id = ${stackId}
    order by from_name, to_name, rel.type, rel.polarity nulls first, rel.modality nulls first
  `);
  const counts = await tx.execute<{ evidence: number; source_documents: number }>(sql`
    select
      (select count(*)::int from kg_evidence where stack_id = ${stackId}) as evidence,
      (select count(*)::int from entity_source_documents where stack_id = ${stackId}) as source_documents
  `);
  return {
    entities: [...entities],
    relationships: [...relationships],
    evidence: counts[0]?.evidence ?? 0,
    sourceDocuments: counts[0]?.source_documents ?? 0,
  };
}

/** Normalizes one event payload by dropping row/document ids and masking remaining UUIDs. */
function normalizePayload(value: unknown): unknown {
  if (typeof value === "string") return UUID_RE.test(value) ? "<uuid>" : value;
  if (Array.isArray(value)) return value.map(normalizePayload);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "id" && key !== "documentId")
      .map(([key, entry]) => [key, normalizePayload(entry)]),
  );
}

/** The semantic `graph_events` rows of one Stack, free of ids, timestamps and sequence numbers. */
export async function normalizedEventsOn(
  tx: Database,
  stackId: string,
): Promise<readonly Record<string, unknown>[]> {
  const rows = await tx.execute<{
    event_type: string;
    stream_kind: string;
    stream_key: string;
    stream_version: number;
    payload: unknown;
  }>(sql`
    select event_type, stream_kind, stream_key, stream_version, payload
    from public.graph_events where stack_id = ${stackId} and graph_kind = 'kg'
    order by seq
  `);
  return rows.map((row) => ({
    event_type: row.event_type,
    stream_kind: row.stream_kind,
    stream_key: row.stream_key,
    stream_version: row.stream_version,
    payload: normalizePayload(row.payload),
  }));
}
