/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-composition-axis.test.ts
 * @description S6, A11's two composition records: how many entity rows and how many relationship
 * rows each DECLARED type carries, in one record per class, each beside the number of rows it was
 * counted against — and both a refusal, never a zero, when the Stack declared no ontology.
 *
 * ## Why there is no finding asserted anywhere in this file
 *
 * A11 is a measurement. "Declared type at zero" is already S3's `kg.type-unused` `info`, and a
 * second rule over one fact is the duplication this campaign already deleted once. So the file
 * asserts two records and, in the last case, that the module exports nothing shaped like a rule:
 * a future edit that gave A11 its own detector would fail here rather than double-report in
 * production.
 *
 * ## Why the declared type with zero rows is in every fixture
 *
 * The whole difference between a measurement and a rule is that the measurement states the
 * declaration's whole picture, including the part the graph does not use. A fixture where every
 * declared type has rows would pass over an implementation that silently dropped the zeros.
 *
 * ## Why a lower-case row value is in the entities fixture
 *
 * Type comparison is EXACT. `organization` is not `ORGANIZATION`, so it is not one of the
 * declared type's rows: it counts towards the population and towards neither the declared count
 * nor the items. A fold would make the two agree, and the campaign forbids a second fold.
 */
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import * as compositionModule from "./type-composition-axis.js";
import {
  ENTITY_COMPOSITION_AXIS,
  ENTITY_POPULATION_LABEL,
  NO_ONTOLOGY_COMPOSITION_REASON,
  RELATIONSHIP_COMPOSITION_AXIS,
  RELATIONSHIP_POPULATION_LABEL,
  measureTypeComposition,
} from "./type-composition-axis.js";

/** What the entities record was counted against, pinned VERBATIM. */
const PINNED_ENTITY_LABEL =
  "entity rows stored in this Stack, every ontology verdict, each one counted under the type " +
  "value it carries";

/** What the relationships record was counted against, pinned VERBATIM. */
const PINNED_RELATIONSHIP_LABEL =
  "relationship rows stored in this Stack, every ontology verdict, each one counted under the " +
  "type value it carries";

/** The refusal S6 requires when the column is NULL, pinned VERBATIM. */
const PINNED_NO_ONTOLOGY_REASON =
  "the index declares no ontology, so per-type composition cannot be named";

/** The Stack's shape, stated once per case; an absent `ontology` leaves the column NULL. */
interface Spec {
  readonly ontology?: unknown;
  readonly entityTypes: readonly string[];
  readonly relationshipTypes?: readonly string[];
}

/** Insert one entity per type, named by position so two entities never share a name. */
async function entityRows(
  client: Sql,
  stackId: string,
  types: readonly string[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const [index, type] of types.entries()) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${`Entity ${String(index)}`}, ${type}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost the type ${type}`);
    ids.push(id);
  }
  return ids;
}

/** Store one relationship per type, between the fixture's first two entities. */
async function relationshipRows(
  client: Sql,
  stackId: string,
  entityIds: readonly string[],
  types: readonly string[],
): Promise<void> {
  if (types.length === 0) return;
  const from = entityIds[0];
  const to = entityIds[1];
  if (from === undefined || to === undefined) {
    throw new Error("a fixture needs two entities before it can store a relationship row");
  }
  for (const type of types) {
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, ${type})`;
  }
}

/** Build the Stack a case describes, then measure both records over it. */
async function measure(slug: string, spec: Spec): Promise<readonly [HealthAxisRecord, HealthAxisRecord]> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const db = createDatabase(client);
    if (spec.ontology !== undefined) {
      // `JSON.stringify(...)::jsonb` is the index's own write idiom; a jsonb STRING instead of an
      // object violates `valid_ontology_is_object`.
      await db.execute(
        sql`update stacks set ontology = ${JSON.stringify(spec.ontology)}::jsonb where id = ${stackId}`,
      );
    }
    const entityIds = await entityRows(client, stackId, spec.entityTypes);
    await relationshipRows(client, stackId, entityIds, spec.relationshipTypes ?? []);
    return await measureTypeComposition(db, stackId);
  });
}

describe("A11 — the entities record, over the entity rows of the Stack", () => {
  it("names one item per declared entity type, zeros included, ordered by type name", async () => {
    const [entities] = await measure("a11-entities", {
      // `relationshipTypes` is a required, non-empty field of the stored ontology, so the entities
      // case declares one type it stores no relationship for.
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY", "PRODUCT"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION", "COMPANY", "organization"],
    });

    expect(entities.axis).toBe("A11-type-composition/entities");
    expect(entities.axis).toBe(ENTITY_COMPOSITION_AXIS);
    expect(entities.state).toBe("measured");
    // Four entity rows, of which three carry a declared type: the lower-case value does not.
    expect(entities.population).toBe(4);
    expect(entities.count).toBe(3);
    expect(entities.populationLabel).toBe(PINNED_ENTITY_LABEL);
    expect(entities.populationLabel).toBe(ENTITY_POPULATION_LABEL);
    expect(entities.items).toEqual([
      { id: "COMPANY", detail: "1 entity row in this Stack carries this type" },
      { id: "ORGANIZATION", detail: "2 entity rows in this Stack carry this type" },
      { id: "PRODUCT", detail: "no entity row in this Stack carries this type" },
    ]);
    expect(entities.reason).toBeUndefined();
  });
});

describe("A11 — the relationships record, over the relationship rows of the Stack", () => {
  it("names one item per declared relationship type, zeros included, ordered by name", async () => {
    const [, relationships] = await measure("a11-relationships", {
      ontology: {
        entityTypes: ["ORGANIZATION"],
        relationshipTypes: ["SUPPLIES", "EMPLOYS", "OWNS"],
      },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES", "OWNS", "RANDOM_LINK"],
    });

    expect(relationships.axis).toBe("A11-type-composition/relationships");
    expect(relationships.axis).toBe(RELATIONSHIP_COMPOSITION_AXIS);
    expect(relationships.state).toBe("measured");
    // Three relationship rows, of which two carry a declared type.
    expect(relationships.population).toBe(3);
    expect(relationships.count).toBe(2);
    expect(relationships.populationLabel).toBe(PINNED_RELATIONSHIP_LABEL);
    expect(relationships.populationLabel).toBe(RELATIONSHIP_POPULATION_LABEL);
    expect(relationships.items).toEqual([
      { id: "EMPLOYS", detail: "no relationship row in this Stack carries this type" },
      { id: "OWNS", detail: "1 relationship row in this Stack carries this type" },
      { id: "SUPPLIES", detail: "1 relationship row in this Stack carries this type" },
    ]);
  });
});

describe("A11 — a Stack that declared no ontology refuses BOTH records", () => {
  it("reports no-verificado on both, with the reason and no figure to mistake for a result", async () => {
    const records = await measure("a11-refusal", {
      entityTypes: ["ORGANIZATION", "ALIEN_CONSTRUCT"],
      relationshipTypes: ["DRIVES"],
    });

    expect(records).toHaveLength(2);
    expect(records[0]?.axis).toBe(ENTITY_COMPOSITION_AXIS);
    expect(records[1]?.axis).toBe(RELATIONSHIP_COMPOSITION_AXIS);
    for (const record of records) {
      expect(record.state).toBe("no-verificado");
      expect(record.count).toBe(0);
      expect(record.population).toBe(0);
      expect(record.reason).toBe(PINNED_NO_ONTOLOGY_REASON);
      expect(record.reason).toBe(NO_ONTOLOGY_COMPOSITION_REASON);
      expect(record.items).toEqual([]);
    }
  });
});

describe("A11 — an empty Stack under a declaration is measured, never refused", () => {
  it("measures nothing as a measurement of nothing, and still names every declared type at zero", async () => {
    const [entities, relationships] = await measure("a11-empty-stack", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: [],
    });

    for (const record of [entities, relationships]) {
      expect(record.state).toBe("measured-empty");
      expect(record.count).toBe(0);
      expect(record.population).toBe(0);
    }
    expect(entities.items).toEqual([
      { id: "COMPANY", detail: "no entity row in this Stack carries this type" },
      { id: "ORGANIZATION", detail: "no entity row in this Stack carries this type" },
    ]);
    expect(relationships.items).toEqual([
      { id: "SUPPLIES", detail: "no relationship row in this Stack carries this type" },
    ]);
  });
});

describe("A11 — a measurement, never a rule", () => {
  it("states exactly the shared shape's fields and exports nothing that speaks like a rule", async () => {
    const records = await measure("a11-shape", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
    });

    for (const record of records) {
      expect(Object.keys(record).sort()).toEqual(
        ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
      );
      expect(record).not.toHaveProperty("direction");
      expect(record).not.toHaveProperty("rule");
      expect(record).not.toHaveProperty("severity");
    }
    const ruleShaped = Object.keys(compositionModule).filter((name) =>
      /rule|detect|finding/i.test(name),
    );
    expect(ruleShaped).toEqual([]);
  });
});
