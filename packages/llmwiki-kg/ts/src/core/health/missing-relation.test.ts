/**
 * @file packages/llmwiki-kg/ts/src/core/health/missing-relation.test.ts
 * @description A6, missing relation: entity pairs that share one source CHUNK in
 * `kg_evidence` and carry no relationship row between them — measured over a named
 * population, with every pair named, and with no severity field anywhere (S6).
 *
 * ## Why the grouping level is pinned, and not just asserted
 *
 * D2 ruled for chunk-level grouping and deferred document-level with its reason (the pair
 * count is quadratic with no defensible cap). A ruling that only lives in a document is a
 * claim nobody checks, so one case below puts two entities in the SAME document and DIFFERENT
 * chunks and requires silence: the axis must not pair them, and it must say its population is
 * zero rather than hide an empty population behind a measured zero.
 *
 * ## Why the resolution is pinned by a bare key beside an anchored one
 *
 * The identity key an evidence ref carries may contain colons BY DESIGN — `jordan#ctx:legal`
 * disambiguates two homonyms (`db/schema.sql:519-521`). Suffix equality, which A1c uses
 * because it never sees a document id, matches the tail of such a ref, so an entity keyed
 * `legal` would absorb the anchored entity's evidence and manufacture a pair out of a chunk
 * neither entity co-occupied. The case below builds exactly that trap and requires BOTH
 * halves: the bare-keyed entity is absent, AND the anchored entity still appears — a guard
 * that silenced both would be a different bug wearing the same test.
 *
 * ## Why direction is not identity here, and why a refusal still links
 *
 * A co-occurring pair is unordered: a row in either orientation joins it, so the direction case
 * links the second entity to the first on purpose. A REFUSED edge is a STORED edge — the
 * report states its figures before any verdict filter and leaves the split to the
 * class-composition axes — so it LINKS the pair, and the refusal itself is A4's finding. The
 * same rule read the other way: a rejected entity is co-observed like any other and can be one
 * half of a reported pair. Both were pinned as the opposite before, and both cases are now
 * inverted rather than deleted, so what they assert is the unfiltered rule.
 *
 * ## No severity, and no reason either
 *
 * The shared record has no severity field and its `state` union is closed (S6), so this suite
 * pins the ABSENCE: "co-occurrence is not evidence of a relation" is a ruling carried by the
 * axis id and the population label, never by a field, and the count needs no `reason` because
 * nothing about the figure itself wants explaining.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { entityRef } from "../../routes/ingest/candidates.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { divergedTables, fingerprintStackTables } from "./health-harness.js";
import {
  MISSING_RELATION_AXIS,
  MISSING_RELATION_POPULATION_LABEL,
  measureMissingRelations,
} from "./missing-relation.js";

/**
 * The denominator sentence, pinned VERBATIM: it says the unit is a PAIR sharing a CHUNK.
 *
 * Written out here rather than compared with itself — the label is the only place the record
 * says which population it counted, so editing the module and editing this string must be
 * one act.
 */
const PINNED_POPULATION_LABEL =
  "entity pairs sharing a source chunk in this Stack, each unordered pair counted once";

/** One entity a fixture creates: its display name, its identity key and its verdict. */
interface EntitySpec {
  readonly name: string;
  readonly identityKey: string;
  readonly verdict?: "accepted" | "rejected";
}

/** One entity-evidence row: which identity key, read from which chunk of the one document. */
interface SpanSpec {
  readonly identityKey: string;
  readonly chunkIndex: number;
}

/** One edge, as `[fromName, toName, verdict]`, linked in declaration order. */
type EdgeSpec = readonly [string, string, "accepted" | "rejected"];

/** What a fixture created, so a case can assert on ids instead of on prose. */
interface Fixture {
  readonly stackId: string;
  readonly ids: Readonly<Record<string, string>>;
}

/** Run the axis over a Stack, the way the route will: one connection, one handle. */
async function measure(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureMissingRelations(createDatabase(client), stackId),
  );
}

/** The entity id a fixture created under `name`, refusing a name it never used. */
function idOf(ids: Readonly<Record<string, string>>, name: string): string {
  const id = ids[name];
  if (id === undefined) throw new Error(`the fixture created no entity named ${name}`);
  return id;
}

/** Insert the one document every span of a fixture belongs to, and return its id. */
async function insertDocument(client: Sql, stackId: string, slug: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${`${slug}.md`}, ${`${stackId}/${slug}.md`}, ${1024},
            ${`hash-${slug}`})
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
  const rows =
    entity.verdict === "rejected"
      ? await client<{ id: string }[]>`
          insert into ontology_entities
            (stack_id, name, type, identity_key, ontology_verdict, ontology_rejection_reason)
          values (${stackId}, ${entity.name}, 'SYSTEM', ${entity.identityKey}, 'rejected',
                  'UNKNOWN_ENTITY_TYPE')
          returning id`
      : await client<{ id: string }[]>`
          insert into ontology_entities (stack_id, name, type, identity_key)
          values (${stackId}, ${entity.name}, 'SYSTEM', ${entity.identityKey})
          returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`entity insert lost ${entity.name}`);
  return id;
}

/**
 * Insert one `entity` evidence row, through the ref builder ingest uses.
 *
 * The ref comes from `entityRef` and not from a hand-written string: a fixture that spells
 * the ref itself can agree with an axis about a ref the writer never emits.
 */
async function insertEvidence(
  client: Sql,
  stackId: string,
  documentId: string,
  span: SpanSpec,
): Promise<void> {
  await client`
    insert into kg_evidence
      (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
    values (${stackId}, 'entity', ${entityRef(documentId, span.identityKey)}, ${documentId},
            ${span.chunkIndex}, ${span.identityKey})`;
}

/** Insert one directed edge of the given verdict. A rejected row MUST carry a reason. */
async function insertEdge(
  client: Sql,
  stackId: string,
  from: string,
  to: string,
  type: string,
  verdict: "accepted" | "rejected",
): Promise<void> {
  if (verdict === "accepted") {
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, ${type})`;
    return;
  }
  await client`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, ontology_verdict,
       ontology_rejection_reason)
    values (${stackId}, ${from}, ${to}, ${type}, 'rejected', 'UNKNOWN_RELATIONSHIP_TYPE')`;
}

/**
 * Build one Stack whose single document carries the entities, spans and edges a case names.
 *
 * A fresh Stack per case, so an exact population assertion cannot be spoiled by another
 * case's rows — several suites share one test database and only the Stack id scopes them.
 *
 * @param slug - Name of the Stack and of its document; visible in a failure message.
 * @param entities - Each entity's name, identity key and verdict, in creation order.
 * @param spans - One `entity` evidence row per entry, all in the one document.
 * @param edges - Directed edges as `[fromName, toName, verdict]`, linked in order.
 * @returns The Stack id and the ids of every entity created, keyed by name.
 */
async function chunkFixture(
  slug: string,
  entities: readonly EntitySpec[],
  spans: readonly SpanSpec[],
  edges: readonly EdgeSpec[],
): Promise<Fixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const documentId = await insertDocument(client, stackId, slug);
    const ids: Record<string, string> = {};
    for (const entity of entities) {
      ids[entity.name] = await insertEntity(client, stackId, entity);
    }
    for (const span of spans) {
      await insertEvidence(client, stackId, documentId, span);
    }
    for (const [index, [from, to, verdict]] of edges.entries()) {
      const type = `links-${String(index)}`;
      await insertEdge(client, stackId, idOf(ids, from), idOf(ids, to), type, verdict);
    }
    return { stackId, ids };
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

describe("A6 — missing relation: the pair, named, and silence when it is linked", () => {
  it("names the pair that shares a chunk and carries no relationship", async () => {
    const { stackId, ids } = await chunkFixture("a6-positive", PAIR, SAME_CHUNK, []);

    const axis = await measure(stackId);

    expect(axis.axis).toBe("A6-missing-relation");
    expect(axis.axis).toBe(MISSING_RELATION_AXIS);
    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(1);
    // One pair, one chunk: the count travels beside its own denominator.
    expect(axis.population).toBe(1);
    // The finding is NAMED, never only numbered: both endpoints, so no second query.
    expect(axis.items).toHaveLength(1);
    const item = axis.items[0];
    expect(item?.detail).toContain("Billing Service");
    expect(item?.detail).toContain("Ledger");
    // The id is built from both entity ids in one canonical order, so it is stable.
    expect(item?.id).toContain(idOf(ids, "Billing Service"));
    expect(item?.id).toContain(idOf(ids, "Ledger"));
  });

  it("reports silence over the same pair when a relationship row joins them", async () => {
    const { stackId } = await chunkFixture(
      "a6-linked",
      PAIR,
      SAME_CHUNK,
      [["Billing Service", "Ledger", "accepted"]],
    );

    const axis = await measure(stackId);

    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(0);
    // Silence with its population: 0 of 1, not "0 of nothing".
    expect(axis.population).toBe(1);
    expect(axis.items).toEqual([]);
  });
});

describe("A6 — missing relation: either direction, and any verdict, links the pair", () => {
  it("treats a relationship row that runs the other way as linked", async () => {
    // Ledger -> Billing Service, and the evidence names them the other way round. A pair has
    // no orientation, so one direction is enough to join it.
    const { stackId } = await chunkFixture(
      "a6-direction",
      PAIR,
      SAME_CHUNK,
      [["Ledger", "Billing Service", "accepted"]],
    );

    const axis = await measure(stackId);

    expect(axis.count).toBe(0);
    expect(axis.population).toBe(1);
    expect(axis.items).toEqual([]);
  });

  it("lets a REFUSED edge link the pair, so it is not reported as missing a relation", async () => {
    // The report states the graph before any verdict filter, so a refused row is a stored row
    // and it joins the pair. This is the OPPOSITE of the filtered rule this case used to pin,
    // over the same fixture: the refusal is A4's finding, not a second finding here.
    const { stackId } = await chunkFixture(
      "a6-rejected-edge",
      PAIR,
      SAME_CHUNK,
      [["Billing Service", "Ledger", "rejected"]],
    );

    const axis = await measure(stackId);

    expect(axis.count).toBe(0);
    expect(axis.population).toBe(1);
    expect(axis.items).toEqual([]);
  });
});

describe("A6 — missing relation: exact ref equality, so a bare key absorbs nothing", () => {
  it("does not let a bare identity key absorb the evidence of an anchored one", async () => {
    // `legal` is the tail of `jordan#ctx:legal`, so a suffix comparison reads the anchored
    // ref as evidence for BOTH and invents a pair in a chunk the bare-keyed entity never
    // occupied. Exact ref equality reads it for the anchored entity alone — which is why the
    // anchored entity must still be reported: the guard cannot be a sieve for both.
    const { stackId, ids } = await chunkFixture(
      "a6-soundness",
      [
        { name: "Legal Team", identityKey: "legal" },
        { name: "Jordan Legal", identityKey: "jordan#ctx:legal" },
        { name: "Contract Review", identityKey: "contract review" },
      ],
      [
        { identityKey: "jordan#ctx:legal", chunkIndex: 0 },
        { identityKey: "contract review", chunkIndex: 0 },
      ],
      [],
    );

    const axis = await measure(stackId);

    const reported = axis.items.map((item) => item.id).join(" ");
    expect(reported).not.toContain(idOf(ids, "Legal Team"));
    // One pair, not three: the phantom pair is absent AND the real one is present.
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(1);
    const item = axis.items[0];
    expect(item?.detail).toContain("Jordan Legal");
    expect(item?.detail).toContain("Contract Review");
    expect(item?.id).toContain(idOf(ids, "Jordan Legal"));
  });
});

describe("A6 — missing relation: one pair counted once, and one chunk per pair", () => {
  it("counts one pair once when it co-occurs in two chunks", async () => {
    const { stackId } = await chunkFixture(
      "a6-dedup",
      PAIR,
      [
        { identityKey: "billing service", chunkIndex: 0 },
        { identityKey: "ledger", chunkIndex: 0 },
        { identityKey: "billing service", chunkIndex: 1 },
        { identityKey: "ledger", chunkIndex: 1 },
      ],
      [],
    );

    const axis = await measure(stackId);

    // Two groups, one pair: a pair is counted once however many chunks it shares.
    expect(axis.count).toBe(1);
    expect(axis.population).toBe(1);
    expect(axis.items).toHaveLength(1);
  });

  it("does not pair two entities that share a document but not a chunk", async () => {
    // D2's ruling made testable: document-level grouping is deferred, so an entity in chunk 0
    // and one in chunk 1 of the same document are NOT a pair, and the axis says its population
    // is zero rather than hiding an empty population behind a measured zero.
    const { stackId } = await chunkFixture(
      "a6-chunk",
      PAIR,
      [
        { identityKey: "billing service", chunkIndex: 0 },
        { identityKey: "ledger", chunkIndex: 1 },
      ],
      [],
    );

    const axis = await measure(stackId);

    expect(axis.items).toEqual([]);
    expect(axis.count).toBe(0);
    // A measured population of zero pairs, never a silent zero.
    expect(axis.population).toBe(0);
    expect(axis.state).toBe("measured-empty");
  });
});

describe("A6 — missing relation: a rejected entity is co-observed, and emptiness is measured", () => {
  it("pairs a rejected entity that shares a chunk with an accepted one", async () => {
    // The inverted half of the old population filter: a rejected entity was extracted from the
    // same chunk, so it is co-observed like any other and the pair is real. Dropping the
    // `ontology_verdict` filter made this case fire, which is exactly what the filter used to
    // suppress — and A4 is still the record that reports the refusal.
    const { stackId, ids } = await chunkFixture(
      "a6-rejected-entity",
      [...PAIR, { name: "Rogue Import", identityKey: "rogue import", verdict: "rejected" }],
      [
        { identityKey: "billing service", chunkIndex: 0 },
        { identityKey: "rogue import", chunkIndex: 0 },
        { identityKey: "ledger", chunkIndex: 1 },
      ],
      [],
    );

    const axis = await measure(stackId);

    // One pair — chunk 0's two entities — and chunk 1's loner contributes none.
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(1);
    const item = axis.items[0];
    expect(item?.detail).toContain("Billing Service");
    expect(item?.detail).toContain("Rogue Import");
    expect(item?.id).toContain(idOf(ids, "Rogue Import"));
  });

  it("measures nothing as a measurement of nothing when no entity evidence exists", async () => {
    const { stackId } = await chunkFixture("a6-empty", PAIR, [], []);

    const axis = await measure(stackId);

    // Entities in the Stack, no `entity` evidence at all: nothing was co-observed, and that
    // is a real measurement of an empty population, never a refusal.
    expect(axis.state).toBe("measured-empty");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
    expect(axis.items).toEqual([]);
  });
});

describe("A6 — missing relation: the record's shape", () => {
  it("states the class it counted in words, and carries no severity and no reason", async () => {
    const { stackId } = await chunkFixture("a6-shape", PAIR, SAME_CHUNK, []);

    const axis = await measure(stackId);

    // The label names the unit: entity pairs sharing a source chunk, counted once each.
    expect(axis.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(axis.populationLabel).toBe(MISSING_RELATION_POPULATION_LABEL);
    expect(axis.populationLabel).toContain("entity pairs sharing a source chunk");
    // S6: no severity field exists, and this axis must not invent one — nor a `reason` that
    // restates the state instead of explaining the count.
    expect(axis).not.toHaveProperty("severity");
    expect(axis.reason).toBeUndefined();
    expect(Object.keys(axis).sort()).toEqual(
      ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
    );
  });
});

describe("A6 — measuring missing relations writes nothing", () => {
  it("leaves every graph table byte-identical around the measurement", async () => {
    const fixture = await chunkFixture("a6-write-pin", PAIR, SAME_CHUNK, []);

    const { before, axis, after } = await withClient(freshDatabaseUrl(), async (client) => {
      const before = await fingerprintStackTables(client, fixture.stackId);
      const axis = await measureMissingRelations(createDatabase(client), fixture.stackId);
      const after = await fingerprintStackTables(client, fixture.stackId);
      return { before, axis, after };
    });

    // The measurement was real, so the pin is not a statement about empty tables.
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(1);
    expect(divergedTables(before, after)).toEqual([]);
    expect(after).toEqual(before);
  });
});
