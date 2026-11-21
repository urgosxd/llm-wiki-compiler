/**
 * @file packages/llmwiki-kg/ts/src/core/lint/relationship-consistency-axis.test.ts
 * @description S4, A9's one axis record: the violations `detectRelationshipConsistency` found,
 * counted beside the relationship rows they were judged against — a measurement over the detector's
 * findings, never a second count of its own making — and a refusal, never a zero, when the Stack
 * declares nothing a pair could be judged against.
 *
 * ## Why both causes of refusal are separate cases
 *
 * `A7` is the precedent: a check that cannot fire ships as a refusal carrying its reason. A9 cannot
 * fire for two different reasons — the Stack has no ontology, or the ontology declares no domain or
 * range — and a single case could not tell one reason from the other. Both states are `no-verificado`
 * with the count fixed at `0`, so the REASON is the whole product, and it is pinned verbatim.
 *
 * ## Why the population is asserted beside the count
 *
 * "1 violation of 2 relationship rows" and "1 of 400,000" are the same digits over different
 * denominators, which is exactly why the shared record carries `population` and a label naming what
 * it counted. The measured case keeps one permitted row beside the violating one, so the record
 * cannot pass by counting its own findings as its denominator.
 *
 * ## Why the empty Stack is measured and not refused
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`: a Stack with a constraining
 * ontology and no relationship rows is a real measurement of nothing, and refusing it would tell an
 * operator the axis was never measured when it was.
 */
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { detectRelationshipConsistency } from "./relationship-consistency.js";
import {
  NO_CONSTRAINT_REASON,
  NO_ONTOLOGY_DOMAIN_RANGE_REASON,
  RELATIONSHIP_CONSISTENCY_AXIS,
  RELATIONSHIP_CONSISTENCY_POPULATION_LABEL,
  measureRelationshipConsistency,
} from "./relationship-consistency-axis.js";

/** The axis id S4 names, pinned VERBATIM. */
const PINNED_AXIS = "A9-relationship-domain-range";

/** The denial S4 requires when the column is NULL, pinned VERBATIM. */
const PINNED_NO_ONTOLOGY_REASON =
  "the index declares no ontology, so no domain or range can be judged";

/** The denial S4 requires when nothing is constrained, pinned VERBATIM. */
const PINNED_NO_CONSTRAINT_REASON =
  "the index declares no relationship domain or range, so no pair can be judged";

/** What the denominator counted, in words, pinned VERBATIM. */
const PINNED_POPULATION_LABEL =
  "relationship rows in this Stack, every verdict class, each pair judged against the domain and " +
  "range its own relationship type declares";

/** One constraint written the way `stacks.ontology` stores it. */
const EMPLOYS_ONTOLOGY = {
  entityTypes: ["COMPANY", "ORGANIZATION", "PERSON"],
  relationshipTypes: ["EMPLOYS"],
  relationships: [{ type: "EMPLOYS", domains: ["COMPANY", "ORGANIZATION"], ranges: ["PERSON"] }],
};

/** The Stack's shape; an absent `ontology` leaves the column NULL and `relationships` a triple. */
interface Spec {
  readonly ontology?: unknown;
  readonly entityTypes: readonly string[];
  /** `[relationship type, from entity index, to entity index]`, indexed into `entityTypes`. */
  readonly relationships: readonly (readonly [string, number, number])[];
}

/** Insert one entity per entry, in order, so a triple can name its endpoints by position. */
async function entityIds(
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

/** Store one relationship per `[type, from index, to index]` triple the case declares. */
async function relationshipRows(
  client: Sql,
  stackId: string,
  ids: readonly string[],
  triples: readonly (readonly [string, number, number])[],
): Promise<void> {
  for (const [type, fromIndex, toIndex] of triples) {
    const from = ids[fromIndex];
    const to = ids[toIndex];
    if (from === undefined || to === undefined) {
      throw new Error(`a fixture never inserted entity ${String(fromIndex)} or ${String(toIndex)}`);
    }
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, ${type})`;
  }
}

/** Build the Stack a case describes, detect its findings, then measure the record over them. */
async function measure(slug: string, spec: Spec): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const db = createDatabase(client);
    if (spec.ontology !== undefined) {
      await db.execute(
        sql`update stacks set ontology = ${JSON.stringify(spec.ontology)}::jsonb where id = ${stackId}`,
      );
    }
    const ids = await entityIds(client, stackId, spec.entityTypes);
    await relationshipRows(client, stackId, ids, spec.relationships);
    const findings = await detectRelationshipConsistency(db, stackId);
    return await measureRelationshipConsistency(db, stackId, findings);
  });
}

describe("A9 — the violating pair, counted beside every relationship row", () => {
  it("counts the violations beside every relationship row, naming each finding", async () => {
    const record = await measure("a9-axis-measured", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [
        ["EMPLOYS", 0, 1],
        ["EMPLOYS", 1, 0],
      ],
    });

    expect(record.axis).toBe(PINNED_AXIS);
    expect(record.axis).toBe(RELATIONSHIP_CONSISTENCY_AXIS);
    expect(record.state).toBe("measured");
    expect(record.count).toBe(1);
    // Two relationship rows, one of them a violation.
    expect(record.population).toBe(2);
    expect(record.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(record.populationLabel).toBe(RELATIONSHIP_CONSISTENCY_POPULATION_LABEL);
    expect(record.items).toEqual([
      {
        id: "EMPLOYS",
        detail:
          'relationship type "EMPLOYS" connects PERSON to COMPANY, which the ontology does not ' +
          'permit: "EMPLOYS" allows domains [COMPANY, ORGANIZATION] and ranges [PERSON]',
      },
    ]);
    expect(Object.keys(record).sort()).toEqual(
      ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
    );
  });
});

describe("A9 — a clean Stack is a zero over a real population", () => {
  it("measures a clean Stack as a zero over a real population, never as a refusal", async () => {
    const record = await measure("a9-axis-clean", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["COMPANY", "ORGANIZATION", "PERSON"],
      relationships: [
        ["EMPLOYS", 0, 2],
        ["EMPLOYS", 1, 2],
      ],
    });

    expect(record.state).toBe("measured");
    expect(record.count).toBe(0);
    expect(record.population).toBe(2);
    expect(record.items).toEqual([]);
    expect(record.reason).toBeUndefined();
  });
});

describe("A9 — a Stack that declared no ontology refuses the record", () => {
  it("reports no-verificado with the reason and no figure to mistake for a result", async () => {
    const record = await measure("a9-axis-no-ontology", {
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(record.axis).toBe(PINNED_AXIS);
    expect(record.state).toBe("no-verificado");
    expect(record.count).toBe(0);
    expect(record.population).toBe(0);
    expect(record.reason).toBe(PINNED_NO_ONTOLOGY_REASON);
    expect(record.reason).toBe(NO_ONTOLOGY_DOMAIN_RANGE_REASON);
    expect(record.items).toEqual([]);
  });
});

describe("A9 — an ontology that constrains no relationship type refuses the record", () => {
  it("reports no-verificado with the declaration's silence as its reason", async () => {
    const record = await measure("a9-axis-no-constraint", {
      ontology: { entityTypes: ["PERSON", "COMPANY"], relationshipTypes: ["EMPLOYS"] },
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(record.state).toBe("no-verificado");
    expect(record.count).toBe(0);
    expect(record.population).toBe(0);
    expect(record.reason).toBe(PINNED_NO_CONSTRAINT_REASON);
    expect(record.reason).toBe(NO_CONSTRAINT_REASON);
    expect(record.items).toEqual([]);
  });
});

describe("A9 — a Stack with no relationship rows is measured, never refused", () => {
  it("measures nothing as a measurement of nothing", async () => {
    const record = await measure("a9-axis-empty", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["COMPANY", "PERSON"],
      relationships: [],
    });

    expect(record.state).toBe("measured-empty");
    expect(record.count).toBe(0);
    expect(record.population).toBe(0);
    expect(record.items).toEqual([]);
  });
});
