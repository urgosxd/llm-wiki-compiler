/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-consistency-axis.test.ts
 * @description S3, A8's two axis records: the undeclared direction over the distinct type
 * values the Stack's rows hold, and the unused direction over the types the ontology declares —
 * each one a measurement over findings the detector already produced (S7), never a count of its
 * own making, and both a refusal when the Stack declared no ontology at all.
 *
 * ## Why the records are asserted field for field, `direction` included
 *
 * The shared shape is declared once in `@repo/foundation` and deliberately carries no
 * `direction`: the graph axes have one direction each, and two directions ship as two records
 * (A1a/A1b/A1c and A4's pair are the precedents). A test that only checked the numbers would
 * pass over a record that grew the field the contract removed, so the key set is pinned twice:
 * once as an exact sorted list, and once as the absence of `direction`.
 *
 * ## Why the population is asserted beside the count
 *
 * "1 undeclared of 3 distinct type values" and "1 of 1" are the same digits over different
 * denominators, which is the whole reason the shape carries `population`. The fixture therefore
 * keeps a DECLARED type nothing uses and a used type the ontology does not declare at the same
 * time, so neither record can pass by counting what the other counted.
 *
 * ## Why the empty Stack is here as well
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`, and the one way to prove the
 * refusal is not being used as a catch-all is to measure a Stack with no rows against a
 * declaration: that is a real measurement of nothing, and it must not read as `no-verificado`.
 */
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import type { KgFinding } from "./findings.js";
import { detectTypeConsistency } from "./type-consistency.js";
import {
  TYPE_UNDECLARED_AXIS,
  TYPE_UNUSED_AXIS,
  UNDECLARED_POPULATION_LABEL,
  UNUSED_POPULATION_LABEL,
  measureTypeConsistency,
} from "./type-consistency-axis.js";

/**
 * Both denominators, pinned VERBATIM: the class is the only thing that makes the number
 * readable, so editing the module and editing these sentences must be one act.
 */
const PINNED_UNDECLARED_LABEL =
  "distinct entity and relationship type values present in this Stack, every verdict class, " +
  "counted once each and compared with the type values the index ontology declares";

/** The other denominator, in words: entity types and relationship types the ontology declares. */
const PINNED_UNUSED_LABEL =
  "entity types and relationship types the index ontology declares, each counted once and " +
  "compared with the distinct type values present in this Stack";

/** The refusal S3 requires when the column is NULL, pinned VERBATIM. */
const PINNED_NO_ONTOLOGY_REASON =
  "the index declares no ontology, so declared-versus-used types cannot be compared";

/** Both records a case measures, in the fixed order the module returns them. */
interface Measured {
  readonly findings: readonly KgFinding[];
  readonly records: readonly [HealthAxisRecord, HealthAxisRecord];
}

/** The Stack's shape, stated once per case; an absent `ontology` leaves the column NULL. */
interface Spec {
  readonly ontology?: unknown;
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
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

/** Build the Stack a case describes, detect its findings, then measure both records over them. */
async function measure(slug: string, spec: Spec): Promise<Measured> {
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
    await relationshipRows(client, stackId, entityIds, spec.relationshipTypes);
    const findings = await detectTypeConsistency(db, stackId);
    const records = await measureTypeConsistency(db, stackId, findings);
    return { findings, records };
  });
}

describe("A8 — the undeclared direction, over the type values the rows hold", () => {
  it("counts the undeclared values beside every distinct value the Stack holds", async () => {
    const { records } = await measure("a8-undeclared", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ALIEN_CONSTRUCT"],
      relationshipTypes: ["SUPPLIES"],
    });
    const [undeclared] = records;

    expect(undeclared.axis).toBe("A8-type-undeclared");
    expect(undeclared.axis).toBe(TYPE_UNDECLARED_AXIS);
    expect(undeclared.state).toBe("measured");
    expect(undeclared.count).toBe(1);
    // Three distinct values: ORGANIZATION, ALIEN_CONSTRUCT and SUPPLIES.
    expect(undeclared.population).toBe(3);
    expect(undeclared.populationLabel).toBe(PINNED_UNDECLARED_LABEL);
    expect(undeclared.populationLabel).toBe(UNDECLARED_POPULATION_LABEL);
    expect(undeclared.items).toEqual([
      {
        id: "ALIEN_CONSTRUCT",
        detail: 'entity type "ALIEN_CONSTRUCT" is not declared in the index ontology',
      },
    ]);
    expect(undeclared.reason).toBeUndefined();
  });
});

describe("A8 — the unused direction, over the types the ontology declares", () => {
  it("counts the unused declared types beside every type the ontology declares", async () => {
    const { records } = await measure("a8-unused", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ALIEN_CONSTRUCT"],
      relationshipTypes: ["SUPPLIES"],
    });
    const unused = records[1];

    expect(unused.axis).toBe("A8-type-unused");
    expect(unused.axis).toBe(TYPE_UNUSED_AXIS);
    expect(unused.state).toBe("measured");
    expect(unused.count).toBe(1);
    // Three declared types: two entity types and one relationship type.
    expect(unused.population).toBe(3);
    expect(unused.populationLabel).toBe(PINNED_UNUSED_LABEL);
    expect(unused.populationLabel).toBe(UNUSED_POPULATION_LABEL);
    expect(unused.items).toEqual([
      {
        id: "COMPANY",
        detail: 'ontology declares entity type "COMPANY" but no entity in this index uses it',
      },
    ]);
    expect(unused.reason).toBeUndefined();
  });
});

describe("A8 — a Stack that declared no ontology refuses BOTH records", () => {
  it("reports no-verificado on both, with the reason and no figure to mistake for a result", async () => {
    const { findings, records } = await measure("a8-refusal", {
      entityTypes: ["ALIEN_CONSTRUCT", "ORGANIZATION"],
      relationshipTypes: ["DRIVES"],
    });
    const [undeclared, unused] = records;

    // The detector said nothing, because there is nothing to compare (S3).
    expect(findings).toEqual([]);
    for (const record of [undeclared, unused]) {
      expect(record.state).toBe("no-verificado");
      expect(record.count).toBe(0);
      expect(record.population).toBe(0);
      expect(record.reason).toBe(PINNED_NO_ONTOLOGY_REASON);
      expect(record.items).toEqual([]);
    }
    expect(undeclared.axis).toBe(TYPE_UNDECLARED_AXIS);
    expect(unused.axis).toBe(TYPE_UNUSED_AXIS);
  });
});

describe("A8 — an empty Stack under a declaration is measured, never refused", () => {
  it("measures nothing as a measurement of nothing, and still counts the unused declarations", async () => {
    const { records } = await measure("a8-empty-stack", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: [],
      relationshipTypes: [],
    });
    const [undeclared, unused] = records;

    expect(undeclared.state).toBe("measured-empty");
    expect(undeclared.count).toBe(0);
    expect(undeclared.population).toBe(0);
    expect(undeclared.items).toEqual([]);
    expect(unused.state).toBe("measured");
    expect(unused.count).toBe(3);
    expect(unused.population).toBe(3);
  });
});

describe("A8 — the record's shape carries no direction", () => {
  it("states exactly the shared shape's fields", async () => {
    const { records } = await measure("a8-shape", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
    });

    for (const record of records) {
      expect(Object.keys(record).sort()).toEqual(
        ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
      );
      expect(record).not.toHaveProperty("direction");
    }
  });
});
