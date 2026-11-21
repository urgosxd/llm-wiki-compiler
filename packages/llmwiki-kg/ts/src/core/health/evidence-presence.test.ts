/**
 * @file packages/llmwiki-kg/ts/src/core/health/evidence-presence.test.ts
 * @description A1c, the third attribution DIRECTION: relationship rows that no `kg_evidence`
 * row ever resolved to — presence of provenance, never ownership by a document.
 *
 * ## Why this is a direction and not a replacement
 *
 * A1a counts a structural 0 (no column on the relationship row), A1b counts coverage of a
 * document SET through the endpoints, and A1c counts rows with NO evidence at all. Three
 * questions, three numerators, ONE denominator: the Stack's own relationship rows.
 *
 * ## Why the fixture writes the ref through the real constructor
 *
 * `kg_evidence.candidate_ref` is not a foreign key and not the relationship id: it is the
 * run-scoped ref ingest composes, ending with the folded endpoints and predicate
 * (`routes/ingest/candidates.ts:100-108`, persisted at
 * `routes/ingest/persist-classification.ts:96-118`). The axis resolves a row to its evidence
 * through that suffix, which is the resolution `routes/reclassify/select.ts:276-293` and
 * `:141-186` already ship. So the fixture calls `relationRef` itself instead of hand-writing
 * a string: a hand-written ref would prove the axis agrees with this test, not with the
 * writer.
 *
 * ## The bisection (S11)
 *
 * The clean half gives every relationship row one evidence row: 0 of N, and nothing named.
 * The dirty half removes exactly one: that row is named, over the SAME N.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { relationRef } from "../../routes/ingest/candidates.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  ATTRIBUTION_POPULATION_LABEL,
  EVIDENCE_ATTRIBUTION_AXIS,
  EVIDENCE_ATTRIBUTION_REASON,
  measureAttribution,
} from "./attribution.js";

/**
 * The reason, pinned VERBATIM.
 *
 * It has to say presence-not-ownership in words, because the digits alone read as ownership:
 * "3 of 3 attributed" is a sentence about who owns what unless the field says that one
 * evidence row proves a candidate came from a document and chunk, and that a row may be
 * merged from many candidates.
 */
const PINNED_REASON =
  "Evidence is recorded per CANDIDATE, so this axis proves PRESENCE and never OWNERSHIP: a " +
  "kg_evidence row proves that a candidate came from a document and a chunk, never that the " +
  "relationship row came from exactly one document, because a row may be merged from many " +
  "candidates and each candidate brings its own span. This count is the relationship rows no " +
  "evidence row resolved to at all — the rows no extraction ever recorded provenance for. It " +
  "does not say the remaining rows are owned by one document; one row's evidence may rest on " +
  "any number of documents, and this axis reads presence through the run-scoped candidate ref " +
  "the ingest wrote, which ends with the row's folded endpoints and predicate and is not a " +
  "foreign key to it (routes/reclassify/select.ts:141-186, the resolution that already ships).";

/** The denominator sentence, pinned verbatim: it describes the population, and only that. */
const PINNED_POPULATION_LABEL = "ontology relationship rows in this Stack";

/** One entity name, one edge between two of them, and whether that edge has evidence. */
interface FixtureSpec {
  readonly slug: string;
  /** Entity names, in graph order: `[from, to]` below indexes into this list. */
  readonly names: readonly string[];
  /** One row per edge: from index, to index, and the predicate the extractor read. */
  readonly edges: readonly (readonly [number, number, string])[];
  /** Indexes into `edges` that get an evidence row. Every other edge gets none. */
  readonly evidenced: readonly number[];
}

/** What one fixture created, so a case can name what it asserts on. */
interface EvidenceFixture {
  readonly stackId: string;
  readonly edgeIds: readonly string[];
}

/**
 * Insert the Stack's entities, in the order the spec names them.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the entities belong to.
 * @param names - Entity names, unique per Stack.
 * @returns The ids the database minted, in spec order.
 */
async function entityRows(
  client: Sql,
  stackId: string,
  names: readonly string[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const name of names) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${name}, 'SYSTEM') returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost the row named ${name}`);
    ids.push(id);
  }
  return ids;
}

/**
 * Insert one document, which every evidence row of the fixture points at.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the document belongs to.
 * @returns The document id.
 */
async function documentRow(client: Sql, stackId: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, 'source.md', ${`${stackId}/source.md`}, 1024, ${`hash-${stackId}`})
    returning id`;
  const documentId = rows[0]?.id;
  if (documentId === undefined) throw new Error("document insert returned no row");
  return documentId;
}

/**
 * Write one `kg_evidence` row for a relationship candidate, through the real ref builder.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the evidence belongs to.
 * @param documentId - The document the candidate was read from.
 * @param names - The two endpoint names, as the extractor spelled them.
 * @param predicate - The verb the extractor read.
 */
async function evidenceRow(
  client: Sql,
  stackId: string,
  documentId: string,
  names: readonly [string, string],
  predicate: string,
): Promise<void> {
  const ref = relationRef(documentId, names[0], predicate, names[1]);
  await client`
    insert into kg_evidence
      (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
    values (${stackId}, 'relationship', ${ref}, ${documentId}, 0, ${predicate})`;
}

/**
 * Create a Stack holding exactly the edges and evidence the spec asks for.
 *
 * @param spec - What the fixture should contain.
 * @returns The Stack id and its edge ids, in spec order.
 */
async function fixture(spec: FixtureSpec): Promise<EvidenceFixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, spec.slug);
    const entityIds = await entityRows(client, stackId, spec.names);
    const documentId = await documentRow(client, stackId);
    const edgeIds: string[] = [];
    for (const [index, [from, to, predicate]] of spec.edges.entries()) {
      const fromEntityId = entityIds[from];
      const toEntityId = entityIds[to];
      const fromName = spec.names[from];
      const toName = spec.names[to];
      if (fromEntityId === undefined || toEntityId === undefined) {
        throw new Error(`edge "${predicate}" names an entity the fixture never created`);
      }
      const rows = await client<{ id: string }[]>`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type, predicate)
        values (${stackId}, ${fromEntityId}, ${toEntityId}, ${predicate}, ${predicate})
        returning id`;
      const id = rows[0]?.id;
      if (id === undefined) throw new Error(`relationship insert lost the edge "${predicate}"`);
      edgeIds.push(id);
      if (spec.evidenced.includes(index) && fromName !== undefined && toName !== undefined) {
        await evidenceRow(client, stackId, documentId, [fromName, toName], predicate);
      }
    }
    return { stackId, edgeIds };
  });
}

/** The A1c record, measured the way the route will: one connection, one handle. */
async function measureAxis(stackId: string): Promise<HealthAxisRecord> {
  const records = await withClient(freshDatabaseUrl(), (client) =>
    measureAttribution(createDatabase(client), stackId),
  );
  const axis = records[2];
  if (axis === undefined) throw new Error("measureAttribution produced no A1c record");
  return axis;
}

/** How many relationship rows `stackId` holds, counted without the axis. */
async function storedEdges(stackId: string): Promise<number> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ count: number }[]>`
      select count(*)::int as count from ontology_relationships where stack_id = ${stackId}`;
    return rows[0]?.count ?? -1;
  });
}

/** Three names, two of them spelled with the folds the ref builder normalizes away. */
const NAMES = ["Billing Service", "Payment  Gateway", "Ledger-Store"] as const;

/** Every edge has provenance: nothing to report, over a population of three. */
const CLEAN: FixtureSpec = {
  slug: "a1c-clean",
  names: NAMES,
  edges: [
    [0, 1, "requires"],
    [1, 2, "produces"],
    [0, 2, "includes"],
  ],
  evidenced: [0, 1, 2],
};

/** The SAME population, with the third edge carrying no evidence row at all. */
const DIRTY: FixtureSpec = {
  slug: "a1c-dirty",
  names: NAMES,
  edges: [
    [0, 1, "requires"],
    [1, 2, "produces"],
    [0, 2, "includes"],
  ],
  evidenced: [0, 1],
};

describe("A1c — a Stack whose every relationship carries evidence reports silence", () => {
  it("reports 0 unevidenced rows over the Stack's real relationship population", async () => {
    const { stackId } = await fixture(CLEAN);

    const axis = await measureAxis(stackId);

    expect(axis.axis).toBe(EVIDENCE_ATTRIBUTION_AXIS);
    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(3);
    expect(axis.population).toBe(await storedEdges(stackId));
    expect(axis.items).toEqual([]);
  });

  it("labels the denominator and nothing else, with presence-not-ownership in `reason`", async () => {
    const { stackId } = await fixture({ ...CLEAN, slug: "a1c-clean-label" });

    const axis = await measureAxis(stackId);

    expect(axis.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(axis.populationLabel).toBe(ATTRIBUTION_POPULATION_LABEL);
    // A figure in the label is a second copy of a derivable number, and a digit in it can
    // drift away from the population it claims to describe.
    expect(axis.populationLabel).not.toMatch(/[0-9]/);
    expect(axis.populationLabel).not.toContain("evidenced");
    expect(axis.reason).toBe(PINNED_REASON);
    expect(axis.reason).toBe(EVIDENCE_ATTRIBUTION_REASON);
  });

  it("states presence, never ownership: per candidate, merged rows, not one document", async () => {
    const { stackId } = await fixture({ ...CLEAN, slug: "a1c-presence" });

    const axis = await measureAxis(stackId);

    expect(axis.reason).toContain("PRESENCE and never OWNERSHIP");
    expect(axis.reason).toContain("per CANDIDATE");
    expect(axis.reason).toContain("merged from many");
    // The reading this field exists to prevent: an evidenced row is owned by one document.
    expect(axis.reason).toContain("never that the relationship row came from exactly one document");
    expect(axis.reason).not.toContain("attributed to exactly one");
  });
});

describe("A1c — a relationship no extraction recorded is named, over the same denominator", () => {
  it("counts it and names the relationship by identity", async () => {
    const { stackId, edgeIds } = await fixture(DIRTY);
    const unevidencedId = edgeIds[2];

    const axis = await measureAxis(stackId);

    expect(axis.count).toBe(1);
    expect(axis.items).toHaveLength(1);
    expect(axis.items[0]?.id).toBe(`ontology_relationships:${String(unevidencedId)}`);
    expect(axis.items[0]?.detail).toBe(
      'relationship "includes" from "Billing Service" to "Ledger-Store" has no kg_evidence row: ' +
        "no extraction ever recorded provenance for it",
    );
  });

  it("keeps the denominator identical to the clean half, so only the numerator moves", async () => {
    const clean = await fixture({ ...CLEAN, slug: "a1c-denominator-clean" });
    const dirty = await fixture({ ...DIRTY, slug: "a1c-denominator-dirty" });

    const cleanAxis = await measureAxis(clean.stackId);
    const dirtyAxis = await measureAxis(dirty.stackId);

    expect(dirtyAxis.population).toBe(cleanAxis.population);
    expect(dirtyAxis.population).toBe(3);
    expect(dirtyAxis.count).not.toBe(cleanAxis.count);
    // One denominator, described one way: the three directions are comparable without a
    // reader wondering whether each counted a different row set.
    expect(dirtyAxis.populationLabel).toBe(cleanAxis.populationLabel);
  });
});

describe("A1c — the resolution, read from the ref the ingest writer really composes", () => {
  it("matches endpoints and predicate through the one label fold, not by exact spelling", async () => {
    // `Payment  Gateway` carries a doubled space and `Ledger-Store` a hyphen; both fold to the
    // form `relationRef` writes into the ref, so an exact-spelling match would find nothing.
    const { stackId } = await fixture({ ...CLEAN, slug: "a1c-fold" });

    const axis = await measureAxis(stackId);

    expect(axis.population).toBe(3);
    expect(axis.count).toBe(0);
  });

  it("measures empty rather than refusing, over a Stack with no relationship row", async () => {
    const stackId = await withClient(freshDatabaseUrl(), (client) =>
      newStack(client, "a1c-empty"),
    );

    const axis = await measureAxis(stackId);

    // Population 0 with count 0 is a SUCCESSFUL measurement of nothing (S5, D4), not a refusal.
    expect(axis.state).toBe("measured-empty");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
    expect(axis.items).toEqual([]);
  });
});
