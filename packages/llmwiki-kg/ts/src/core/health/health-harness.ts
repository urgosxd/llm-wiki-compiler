/**
 * @file packages/llmwiki-kg/ts/src/core/health/health-harness.ts
 * @description The populated Stack the graph health suites measure, and the content
 * fingerprint that proves measuring it wrote nothing (S10).
 *
 * ## Why one harness and not a copy per suite
 *
 * Two suites need the same two things — a Stack whose every axis has a non-trivial
 * population, and a before/after proof that reading it changed nothing. The mutation pin
 * runs the axis modules directly and the route suite drives the same Stack through HTTP, so
 * a second copy of the fixture would let the two prove different things while both passing.
 *
 * ## Why the fingerprint digests the WHOLE row, and not its count
 *
 * A counts-only snapshot cannot see an `UPDATE`: bumping a `confidence`, rewriting a
 * rejected row's reason, or moving `last_seen_at` leaves every `count(*)` exactly as it was,
 * so a "row counts unchanged" assertion passes over a write that really happened. Each table
 * therefore contributes `md5(string_agg(t::text, '|' order by t::text))` — every column of
 * every row, in an order derived from the content itself — so any change in any column of any
 * row changes the digest, while the physical row order cannot.
 *
 * That is the idiom this repository already uses to pin a write-free path
 * (`packages/llmwiki-kg/ts/src/routes/ingest-harness.ts:274-298`,
 * `test/fixtures/report-only.ts:51`), reused rather than reinvented. The one deliberate
 * difference: this harness digests `stack_documents` as a WHOLE row too. The ingest harness
 * restricts that table to `id` plus its `audit` blob because an upload owns the file
 * metadata, but a health read must leave `source_hash` alone as well — that column is the
 * document version every staleness argument depends on.
 *
 * ## Why the fixture is populated on every axis at once
 *
 * An axis whose population is 0 is `measured-empty`, and a pin that only ever saw empty
 * tables would pass no matter what a future "repair" did to them. So the Stack carries two
 * documents with distinct `source_hash` and distinct chunks, five entities, five
 * relationships, both verdict classes on both tables, one edge whose endpoint no document
 * fed, `entity_source_documents` rows for the entities that do have a document, and
 * `kg_evidence` rows for two of the five edges — so A1c is neither fully evidenced nor
 * fully bare.
 *
 * Nothing here is part of the shipped read path: it is a fixture module the suites import.
 */

import type { Sql } from "postgres";

import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { relationRef } from "../../routes/ingest/candidates.js";

/**
 * The tables the health report reads, and therefore the tables it must leave byte-identical.
 *
 * `stack_documents` and `document_chunks` are here although no axis counts their rows: A1b
 * joins through `entity_source_documents` into both, and a write to a chunk's `content_hash`
 * is exactly the kind of "correction" the fingerprint exists to catch. `kg_evidence` is here
 * because A1c reads it: the evidence-presence axis resolves a relationship row to its
 * candidate refs, so an evidence row is one of the rows a smuggled repair could touch.
 */
export const HEALTH_FINGERPRINT_TABLES = [
  "ontology_entities",
  "ontology_relationships",
  "entity_source_documents",
  "stack_documents",
  "document_chunks",
  "kg_evidence",
] as const;

/** One of the tables {@link HEALTH_FINGERPRINT_TABLES} covers. */
export type HealthFingerprintTable = (typeof HEALTH_FINGERPRINT_TABLES)[number];

/** What one table held: how many rows, and a digest of every value in them. */
export interface TableFingerprint {
  /** Row count. Reported beside the digest so a snapshot of NOTHING is recognizable. */
  readonly rows: number;
  /** Lowercase hex md5 of the ordered full-row dump; empty string for an empty table. */
  readonly digest: string;
}

/** Every fingerprinted table's state, keyed by table so a failure can name the one that moved. */
export type HealthFingerprint = Readonly<Record<HealthFingerprintTable, TableFingerprint>>;

/**
 * The one statement that fingerprints every table, one `union all` branch each.
 *
 * One round trip rather than five so all five digests describe the same instant. The table
 * names are written out here instead of interpolated, so no caller can fingerprint a table
 * this harness did not declare; `$1` is the Stack the caller names.
 */
const FINGERPRINT_SQL = HEALTH_FINGERPRINT_TABLES.map(
  (table) =>
    `select '${table}' as table_name, count(*)::int as row_count,
            coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as digest
       from ${table} t where t.stack_id = $1`,
).join("\nunion all\n");

/** One row of {@link FINGERPRINT_SQL}'s result. */
type FingerprintRow = { table_name: string; row_count: number; digest: string };

/**
 * Fingerprint every graph table of one Stack.
 *
 * @param client - Connection to the fixture database. Callers pass the SAME session to the
 *   before and after reads, so session settings cannot make two digests differ on their own.
 * @param stackId - The Stack whose rows are the subject.
 * @returns Table name → row count and content digest, for all five tables.
 * @throws {Error} When the statement does not report one of the declared tables: a missing
 *   table is a failed read, never a silently-absent entry.
 */
export async function fingerprintStackTables(
  client: Sql,
  stackId: string,
): Promise<HealthFingerprint> {
  const rows = await client.unsafe<FingerprintRow[]>(FINGERPRINT_SQL, [stackId]);
  const seen = new Map(rows.map((row) => [row.table_name, row]));
  const fingerprint: Partial<Record<HealthFingerprintTable, TableFingerprint>> = {};
  for (const table of HEALTH_FINGERPRINT_TABLES) {
    const row = seen.get(table);
    if (row === undefined) {
      throw new Error(`the fingerprint statement reported no state for ${table}`);
    }
    fingerprint[table] = { rows: row.row_count, digest: row.digest };
  }
  return fingerprint as HealthFingerprint;
}

/**
 * The tables whose fingerprints differ, sorted so a failure message is stable.
 *
 * A digest change and a row-count change are both reported, and a table present on only one
 * side cannot happen here — but the comparison is written to name it if it ever does.
 *
 * @param before - The snapshot taken before the run.
 * @param after - The snapshot taken after it.
 * @returns The tables that moved, by name.
 */
export function divergedTables(before: HealthFingerprint, after: HealthFingerprint): readonly string[] {
  return HEALTH_FINGERPRINT_TABLES.filter(
    (table) =>
      before[table].rows !== after[table].rows || before[table].digest !== after[table].digest,
  );
}

/** The ids and text one populated fixture created, so a case can name what it is asserting on. */
export interface PopulatedStack {
  /** The Stack every axis measures. */
  readonly stackId: string;
  /** The two documents, in creation order: `alpha` first, `beta` second. */
  readonly documentIds: readonly [string, string];
  /** The one entity no document fed, which is what makes A1b's numerator nonzero. */
  readonly unsourcedEntityId: string;
  /** The rejected entity, which is what makes A4's entity numerator nonzero. */
  readonly rejectedEntityId: string;
  /** The edge whose from-endpoint has no document, which is what A1b names. */
  readonly unsourcedEdgeId: string;
  /** The rejected edge, which is what makes A4's relationship numerator nonzero. */
  readonly rejectedEdgeId: string;
}

/** The names one fixture is built from, named once because the SQL reads better with them. */
const NAMES = {
  billing: "Billing Service",
  payment: "Payment Gateway",
  ledger: "Ledger",
  unsourced: "Orphan Widget",
  rejected: "Rejected Entity",
} as const;

/** The reason a rejected entity carries; one of the four the CHECK admits. */
const ENTITY_REASON = "UNKNOWN_ENTITY_TYPE";

/** The reason a rejected edge carries, from the same closed domain. */
const RELATIONSHIP_REASON = "UNKNOWN_RELATIONSHIP_TYPE";

/** One entity to insert: its name, and its verdict. */
interface EntitySpec {
  readonly name: string;
  readonly verdict: "accepted" | "rejected";
}

/** Every entity the fixture creates, in the order their ids are returned. */
const ENTITIES: readonly EntitySpec[] = [
  { name: NAMES.billing, verdict: "accepted" },
  { name: NAMES.payment, verdict: "accepted" },
  { name: NAMES.ledger, verdict: "accepted" },
  { name: NAMES.unsourced, verdict: "accepted" },
  { name: NAMES.rejected, verdict: "rejected" },
];

/** One edge to insert, indexed into the entity ids, with its verdict. */
interface EdgeSpec {
  readonly from: number;
  readonly to: number;
  readonly type: string;
  readonly verdict: "accepted" | "rejected";
}

/** Billing 0, Payment 1, Ledger 2, Orphan 3, Rejected 4. Orphan is the unsourced one. */
const EDGES: readonly EdgeSpec[] = [
  { from: 0, to: 1, type: "requires", verdict: "accepted" },
  { from: 1, to: 0, type: "triggers", verdict: "accepted" },
  { from: 0, to: 2, type: "produces", verdict: "accepted" },
  { from: 3, to: 0, type: "feeds", verdict: "accepted" },
  { from: 0, to: 2, type: "rejected-links", verdict: "rejected" },
];

/** How many chunks each document carries, so `document_chunks` is populated on both. */
const CHUNKS_PER_DOCUMENT = 2;

/**
 * Insert the Stack's documents and their chunks.
 *
 * The two `source_hash` values differ on purpose: they are the document version a staleness
 * argument would compare against, and the fingerprint digests the whole row so a write to
 * either one fails the pin.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the documents belong to.
 * @param slug - Name the documents after, so two fixtures never collide on a storage path.
 * @returns The two document ids, in creation order.
 */
async function documentRows(
  client: Sql,
  stackId: string,
  slug: string,
): Promise<readonly [string, string]> {
  const ids: string[] = [];
  for (const [index, name] of ["alpha", "beta"].entries()) {
    const rows = await client<{ id: string }[]>`
      insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
      values (${stackId}, ${`${name}.md`}, ${`${stackId}/${slug}-${name}.md`}, ${2048},
              ${`hash-${slug}-${name}`})
      returning id`;
    const documentId = rows[0]?.id;
    if (documentId === undefined) throw new Error(`document insert lost ${name}.md`);
    ids.push(documentId);
    for (let chunk = 0; chunk < CHUNKS_PER_DOCUMENT; chunk += 1) {
      await client`
        insert into document_chunks (document_id, stack_id, chunk_index, content, content_hash)
        values (${documentId}, ${stackId}, ${chunk},
                ${`${name} chunk ${String(chunk)}`}, ${`chunk-${slug}-${name}-${String(chunk)}`})`;
    }
  }
  const [first, second] = ids;
  if (first === undefined || second === undefined) {
    throw new Error("the fixture needs two documents and did not create them");
  }
  return [first, second];
}

/**
 * Insert every entity of the fixture, returning their ids in {@link ENTITIES} order.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the entities belong to.
 * @returns One id per entity, in the order the specs were declared.
 */
async function entityRows(client: Sql, stackId: string): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const entity of ENTITIES) {
    const rows =
      entity.verdict === "accepted"
        ? await client<{ id: string }[]>`
            insert into ontology_entities (stack_id, name, type)
            values (${stackId}, ${entity.name}, 'SYSTEM') returning id`
        : await client<{ id: string }[]>`
            insert into ontology_entities
              (stack_id, name, type, ontology_verdict, ontology_rejection_reason)
            values (${stackId}, ${entity.name}, 'SYSTEM', 'rejected', ${ENTITY_REASON}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost ${entity.name}`);
    ids.push(id);
  }
  return ids;
}

/**
 * Insert every edge of the fixture, returning their ids in {@link EDGES} order.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the edges belong to.
 * @param entityIds - Every entity id, indexed as {@link EDGES} names them.
 * @returns One id per edge, in the order the specs were declared.
 */
async function edgeRows(
  client: Sql,
  stackId: string,
  entityIds: readonly string[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const edge of EDGES) {
    const fromEntityId = entityIds[edge.from];
    const toEntityId = entityIds[edge.to];
    if (fromEntityId === undefined || toEntityId === undefined) {
      throw new Error(`edge "${edge.type}" names an entity the fixture never created`);
    }
    const rows =
      edge.verdict === "accepted"
        ? await client<{ id: string }[]>`
            insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
            values (${stackId}, ${fromEntityId}, ${toEntityId}, ${edge.type}) returning id`
        : await client<{ id: string }[]>`
            insert into ontology_relationships
              (stack_id, from_entity_id, to_entity_id, type, ontology_verdict,
               ontology_rejection_reason)
            values (${stackId}, ${fromEntityId}, ${toEntityId}, ${edge.type}, 'rejected',
                    ${RELATIONSHIP_REASON}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`relationship insert lost the edge "${edge.type}"`);
    ids.push(id);
  }
  return ids;
}

/**
 * Give the three sourced entities a source document.
 *
 * Billing comes from `alpha`, Payment from `beta`, and Ledger from BOTH — a two-document
 * entity, which is the shape A1b's union is defined over. Orphan Widget and the rejected
 * entity get no document at all, which is what gives A1b something to report.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the rows belong to.
 * @param entityIds - Every entity id, indexed as {@link ENTITIES} names them.
 * @param documentIds - The two documents, `alpha` first.
 */
async function sourceDocumentRows(
  client: Sql,
  stackId: string,
  entityIds: readonly string[],
  documentIds: readonly [string, string],
): Promise<void> {
  const links: readonly (readonly [number, number])[] = [
    [0, 0],
    [1, 1],
    [2, 0],
    [2, 1],
  ];
  for (const [entityIndex, documentIndex] of links) {
    const entityId = entityIds[entityIndex];
    const documentId = documentIds[documentIndex];
    if (entityId === undefined || documentId === undefined) {
      throw new Error("a source-document link names a row the fixture never created");
    }
    await client`
      insert into entity_source_documents (entity_id, document_id, stack_id)
      values (${entityId}, ${documentId}, ${stackId})`;
  }
}

/**
 * Give two of the five edges an evidence row each, through the ref builder ingest uses.
 *
 * Two and not five on purpose: a Stack where every edge is evidenced would make A1c's
 * numerator 0, and a pin that only ever saw silence could not tell a working axis from one
 * that never reports. The refs come from `relationRef` rather than a hand-written string, so
 * the fixture and the axis cannot agree on a spelling the writer never emits.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the evidence belongs to.
 * @param documentIds - The two documents, `alpha` first.
 */
async function evidenceRows(
  client: Sql,
  stackId: string,
  documentIds: readonly [string, string],
): Promise<void> {
  const spans: readonly (readonly [number, string, number, string])[] = [
    [0, NAMES.billing, 1, "requires"],
    [1, NAMES.payment, 0, "triggers"],
  ];
  for (const [documentIndex, fromName, toIndex, predicate] of spans) {
    const documentId = documentIds[documentIndex];
    const toName = toIndex === 1 ? NAMES.payment : NAMES.billing;
    if (documentId === undefined) throw new Error("evidence names a document the fixture never created");
    await client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${stackId}, 'relationship', ${relationRef(documentId, fromName, predicate, toName)},
              ${documentId}, 0, ${predicate})`;
  }
}

/**
 * One id from a list the fixture built, refusing an index it never created.
 *
 * @param ids - The ids, in declaration order.
 * @param index - Which one is wanted.
 * @param what - What that row is, for the failure message.
 * @returns The id.
 * @throws {Error} When the index names a row the fixture did not create.
 */
function idAt(ids: readonly string[], index: number, what: string): string {
  const id = ids[index];
  if (id === undefined) throw new Error(`the fixture created no ${what}`);
  return id;
}

/**
 * Create a Stack that populates every axis at once.
 *
 * @param slug - Name of the Stack and of its fixture files; visible in a failure message.
 * @returns The Stack and the ids a case asserts on.
 */
export async function createPopulatedStack(slug: string): Promise<PopulatedStack> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const documentIds = await documentRows(client, stackId, slug);
    const entityIds = await entityRows(client, stackId);
    const edgeIds = await edgeRows(client, stackId, entityIds);
    await sourceDocumentRows(client, stackId, entityIds, documentIds);
    await evidenceRows(client, stackId, documentIds);
    return {
      stackId,
      documentIds,
      unsourcedEntityId: idAt(entityIds, 3, "orphan entity"),
      rejectedEntityId: idAt(entityIds, 4, "rejected entity"),
      unsourcedEdgeId: idAt(edgeIds, 3, "unsourced edge"),
      rejectedEdgeId: idAt(edgeIds, 4, "rejected edge"),
    };
  });
}
