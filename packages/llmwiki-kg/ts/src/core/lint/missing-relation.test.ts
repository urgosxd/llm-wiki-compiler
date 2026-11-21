/**
 * @file packages/llmwiki-kg/ts/src/core/lint/missing-relation.test.ts
 * @description S7, A6's detector: every entity pair that shares one source CHUNK in
 * `kg_evidence` while no relationship row joins the pair, as one finding per distinct
 * (pair, document, chunk) — deterministic, exact, and with no model anywhere in the predicate.
 *
 * ## Why the granularity is pinned at chunk level, and pinned twice
 *
 * The finding is the lint's product and a reader acts on it by going to a chunk, so the
 * message names the document and the chunk while the subject names the pair. A finding that
 * collapsed a pair's two chunks into one would hide the second chunk; a finding emitted per
 * evidence row would repeat the same sentence over a chunk that stored several rows for one
 * entity. One case therefore puts the same pair in TWO chunks beside a duplicated evidence row
 * and requires exactly two findings, with their exact messages.
 *
 * ## Why a linked pair must be silent, and a linked pair in the OTHER direction too
 *
 * `ontology_relationships` is directed, but relatedness is not: one row in either orientation
 * joins the pair, so the second case links the pair backwards on purpose. Silence is the whole
 * rule — the finding exists only where nothing connects the two entities.
 *
 * ## Why the ordering case is separate
 *
 * The list is the product, so its order is part of it: a caller diffing two runs must not see
 * churn because PostgreSQL returned rows in a different heap order. The case puts three
 * entities in one chunk, so all three unordered pairs exist under one rule and one class, and
 * requires them ordered by subject — which is itself the pair sorted lexicographically inside
 * the string, and not the order the rows arrived in.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { entityRef } from "../../routes/ingest/candidates.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import type { KgFinding } from "./findings.js";
import { detectMissingRelations } from "./missing-relation.js";

/** One entity a fixture creates: the name a reader sees, and the key its evidence ref carries. */
interface EntitySpec {
  readonly name: string;
  readonly identityKey: string;
}

/** One `entity` evidence row: whose evidence, in which chunk, and how many rows say it. */
interface SpanSpec {
  readonly identityKey: string;
  readonly chunkIndex: number;
  /** Stored evidence rows for that entity in that chunk; a repeat must not add a finding. */
  readonly rows?: number;
}

/** One edge, as `[from name, to name]`, linked in the fixture's creation order. */
type EdgeSpec = readonly [string, string];

/** What a fixture created, so a case can assert on the real document id. */
interface Fixture {
  readonly documentId: string;
  readonly findings: readonly KgFinding[];
}

/** Insert the one document every span of a fixture belongs to, and return its id. */
async function insertDocument(client: Sql, stackId: string, slug: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${`${slug}.md`}, ${`${stackId}/${slug}.md`}, ${1024}, ${`hash-${slug}`})
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`document insert lost ${slug}.md`);
  return id;
}

/** Insert one entity with an EXPLICIT identity key, and return its id. */
async function insertEntity(
  client: Sql,
  stackId: string,
  entity: EntitySpec,
): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type, identity_key)
    values (${stackId}, ${entity.name}, 'SYSTEM', ${entity.identityKey})
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`entity insert lost ${entity.name}`);
  return id;
}

/** Insert the evidence rows one span declares, through the ref builder the ingest path uses. */
async function insertEvidence(
  client: Sql,
  stackId: string,
  documentId: string,
  span: SpanSpec,
): Promise<void> {
  for (let index = 0; index < (span.rows ?? 1); index += 1) {
    await client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${stackId}, 'entity', ${entityRef(documentId, span.identityKey)}, ${documentId},
              ${span.chunkIndex}, ${`${span.identityKey} quote ${String(index)}`})`;
  }
}

/** Build the Stack a case describes and run the detector over it. */
async function lint(
  slug: string,
  entities: readonly EntitySpec[],
  spans: readonly SpanSpec[],
  edges: readonly EdgeSpec[],
): Promise<Fixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const documentId = await insertDocument(client, stackId, slug);
    const ids = new Map<string, string>();
    for (const entity of entities) {
      ids.set(entity.name, await insertEntity(client, stackId, entity));
    }
    for (const span of spans) await insertEvidence(client, stackId, documentId, span);
    for (const [from, to] of edges) {
      const fromId = ids.get(from);
      const toId = ids.get(to);
      if (fromId === undefined || toId === undefined) {
        throw new Error(`edge "${from}" -> "${to}" names an entity the fixture never created`);
      }
      await client`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${stackId}, ${fromId}, ${toId}, 'links')`;
    }
    const findings = await detectMissingRelations(createDatabase(client), stackId);
    return { documentId, findings };
  });
}

/** The two entities nearly every case measures, so a case names only what it changes. */
const PAIR: readonly EntitySpec[] = [
  { name: "Billing Service", identityKey: "billing service" },
  { name: "Ledger", identityKey: "ledger" },
];

/** Both of {@link PAIR} reading the same chunk, which is what makes them a pair. */
const SAME_CHUNK: readonly SpanSpec[] = [
  { identityKey: "billing service", chunkIndex: 0 },
  { identityKey: "ledger", chunkIndex: 0 },
];

/** The sentence S7 requires, with the pair and the chunk a case measured substituted in. */
function messageOf(
  documentId: string,
  left: string,
  right: string,
  chunkIndex: number,
): string {
  return (
    `entities "${left}" and "${right}" co-occur in document ${documentId} chunk ` +
    `${String(chunkIndex)} but no relationship connects them`
  );
}

describe("A6 — a pair that shares a chunk and carries no relationship", () => {
  it("reports one finding in S7's exact words, naming the pair, the document and the chunk", async () => {
    const fixture = await lint("a6-lint-pair", PAIR, SAME_CHUNK, []);

    expect(fixture.findings).toEqual([
      {
        rule: "kg.missing-relation",
        severity: "info",
        tier: "deterministic",
        class: "relationship",
        subject: "'Billing Service' and 'Ledger'",
        message: messageOf(fixture.documentId, "Billing Service", "Ledger", 0),
      },
    ]);
  });

  it("stays silent over the same pair when one relationship row joins it, either way round", async () => {
    // Ledger -> Billing Service, while the evidence names them the other way round: a pair has
    // no orientation, so one direction is enough to join it.
    const fixture = await lint("a6-lint-linked", PAIR, SAME_CHUNK, [
      ["Ledger", "Billing Service"],
    ]);

    expect(fixture.findings).toEqual([]);
  });
});

describe("A6 — one finding per distinct (pair, document, chunk)", () => {
  it("reports each chunk once, never once per pair and never once per evidence row", async () => {
    const fixture = await lint(
      "a6-lint-per-chunk",
      PAIR,
      [
        { identityKey: "billing service", chunkIndex: 0, rows: 2 },
        { identityKey: "ledger", chunkIndex: 0 },
        { identityKey: "billing service", chunkIndex: 1 },
        { identityKey: "ledger", chunkIndex: 1 },
      ],
      [],
    );

    expect(fixture.findings.map((finding) => finding.message)).toEqual([
      messageOf(fixture.documentId, "Billing Service", "Ledger", 0),
      messageOf(fixture.documentId, "Billing Service", "Ledger", 1),
    ]);
  });
});

describe("A6 — determinism: one order, whatever the rows say", () => {
  it("orders by rule, class, subject and message, with each pair sorted inside its subject", async () => {
    const fixture = await lint(
      "a6-lint-order",
      [
        { name: "Ledger", identityKey: "ledger" },
        { name: "Audit Log", identityKey: "audit log" },
        { name: "Billing Service", identityKey: "billing service" },
      ],
      [
        { identityKey: "ledger", chunkIndex: 0 },
        { identityKey: "audit log", chunkIndex: 0 },
        { identityKey: "billing service", chunkIndex: 0 },
      ],
      [],
    );

    expect(
      fixture.findings.map((finding) => [finding.rule, finding.class, finding.subject]),
    ).toEqual([
      ["kg.missing-relation", "relationship", "'Audit Log' and 'Billing Service'"],
      ["kg.missing-relation", "relationship", "'Audit Log' and 'Ledger'"],
      ["kg.missing-relation", "relationship", "'Billing Service' and 'Ledger'"],
    ]);
  });
});
