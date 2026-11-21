/**
 * @file packages/llmwiki-kg/ts/src/core/health/endpoint-integrity.test.ts
 * @description A3, endpoint integrity: a `0` that means something, because the SCHEMA is
 * what makes it 0 — and the proof of that is the database REFUSING the row.
 *
 * ## Why this axis's bisection looks different from the other axes'
 *
 * S11 requires every axis to be bisected: a fixture carrying the condition produces the
 * finding with its population, and a clean one produces silence with its population. For
 * A3 the negative half CANNOT be written the usual way, and pretending otherwise would be
 * the exact lie this axis exists to refuse. `from_entity_id` and `to_entity_id` are
 * `not null ... references ontology_entities(id)` (`db/schema.sql:185-186`), both live
 * foreign keys, so a dangling endpoint cannot be persisted: there is no fixture in this
 * database that produces a nonzero count. A test that manufactured one by disabling the
 * constraint would be testing a schema this project does not have.
 *
 * So the honest form of S11 for an axis that is 0 by construction is to prove the
 * construction. The negative half here is the INSERT THAT IS REFUSED: a fixture attempts a
 * relationship whose `from_entity_id` names no entity, the database throws, and the axis
 * still reports the same `0` over the same population afterwards. That asserts the two
 * facts that actually carry the number's meaning — the constraint is enforced, and the
 * measurement is unaffected by a rejected write — instead of asserting a finding that can
 * never exist.
 *
 * ## What "population" is, and why it is scoped to a Stack
 *
 * The count is meaningless without the denominator it was measured over (S3), so the axis
 * states the relationship rows of ONE Stack: that is the unit the health route serves, and
 * a graph-wide count is not even deterministic under this repository's suites, which run
 * several test files per database.
 *
 * Every case drives the same public entry point the route will call and reads nothing
 * until the axis has reported, so a change to the query is visible here and a change to a
 * reader's filter is not silently absorbed.
 */
import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { freshDatabaseUrl, newStack, twoEntities } from "../../schema-open-classification-harness.js";
import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  ENDPOINT_INTEGRITY_AXIS,
  ENDPOINT_INTEGRITY_POPULATION_LABEL,
  ENDPOINT_INTEGRITY_REASON,
  measureEndpointIntegrity,
} from "./endpoint-integrity.js";

/**
 * The foreign-key sentence, pinned VERBATIM.
 *
 * Written out here rather than compared with itself, because this is the sentence that
 * carries the axis's whole point: the 0 is 0 because a constraint forbids the finding.
 * Editing the module and editing this string have to be the same act.
 */
const PINNED_REASON =
  "0 is structural, not a check that found nothing: from_entity_id and to_entity_id are NOT NULL " +
  "foreign keys into ontology_entities (db/schema.sql:185-186), so a relationship row whose endpoint " +
  "does not resolve cannot be stored, and this count is 0 for every row that can ever exist.";

/**
 * The denominator sentence, pinned verbatim too — it must describe a population and only
 * a population.
 */
const PINNED_POPULATION_LABEL = "ontology relationship rows in this Stack";

/**
 * Two entities and `edges` relationships between them, inside one new Stack.
 *
 * The edges alternate direction so the identity key is distinct without inventing
 * predicate names, and the Stack is fresh per case so one case can never read another's
 * rows — which is what makes an exact population assertion meaningful here.
 *
 * @param slug - Name of the Stack, visible in a failure message.
 * @param edges - How many relationship rows to create.
 * @returns The Stack id and the two entity ids.
 */
async function fixture(
  slug: string,
  edges: number,
): Promise<{ readonly stackId: string; readonly entities: readonly [string, string] }> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const entities = await twoEntities(client, stackId, ["Billing Service", "Payment Gateway"]);
    for (let index = 0; index < edges; index += 1) {
      const [from, to] = index % 2 === 0 ? entities : [entities[1], entities[0]];
      await client`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${stackId}, ${from}, ${to}, ${`links-${String(index)}`})`;
    }
    return { stackId, entities };
  });
}

/**
 * Run the axis over a Stack, the way the route will: one connection, one handle.
 *
 * @param stackId - The Stack whose relationships are measured.
 * @returns The axis record, exactly as a report would carry it.
 */
async function measure(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureEndpointIntegrity(createDatabase(client), stackId),
  );
}

/** How many relationship rows `stackId` actually holds, counted without the axis. */
async function storedEdges(stackId: string): Promise<number> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ count: number }[]>`
      select count(*)::int as count from ontology_relationships where stack_id = ${stackId}`;
    return rows[0]?.count ?? -1;
  });
}

/** Attempt a relationship whose `from_entity_id` names no entity at all. */
async function insertDanglingEdge(client: Sql, stackId: string, toEntityId: string): Promise<void> {
  await client`
    insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
    values (${stackId}, ${randomUUID()}, ${toEntityId}, 'dangles')`;
}

describe("A3 — endpoint integrity is zero because the foreign key says so", () => {
  it("reports a measured 0 over the Stack's real relationship population", async () => {
    const { stackId } = await fixture("a3-clean", 2);

    const axis = await measure(stackId);

    expect(axis.axis).toBe(ENDPOINT_INTEGRITY_AXIS);
    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(2);
    expect(axis.population).toBe(await storedEdges(stackId));
    expect(axis.items).toEqual([]);
  });

  it("states the foreign key as the reason for the 0, with its schema citation", async () => {
    const { stackId } = await fixture("a3-reason", 1);

    const axis = await measure(stackId);

    // Not "a check found nothing": the 0 is a consequence of the constraint, and the
    // record carries that sentence in `reason` — the field whose job on a measured axis
    // is to say why the number is what it is.
    expect(axis.reason).toBe(PINNED_REASON);
    expect(axis.reason).toBe(ENDPOINT_INTEGRITY_REASON);
    expect(axis.reason).toContain("db/schema.sql:185-186");
    expect(axis.reason).toContain("foreign key");
  });

  it("keeps the denominator label describing the denominator, and nothing else", async () => {
    const { stackId } = await fixture("a3-label", 1);

    const axis = await measure(stackId);

    // The foreign-key explanation belongs to the NUMERATOR, so it must not be buried in
    // the label that says what the denominator counted: a reader who took the label for a
    // denominator description would find a claim about the count inside it.
    expect(axis.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(axis.populationLabel).toBe(ENDPOINT_INTEGRITY_POPULATION_LABEL);
    expect(axis.populationLabel).not.toContain("foreign key");
    expect(axis.populationLabel).not.toContain("db/schema.sql");
    expect(axis.populationLabel).not.toContain(PINNED_REASON);
  });

  it("measures nothing over a Stack with no relationships, as a Measurement of nothing", async () => {
    const { stackId } = await fixture("a3-empty", 0);

    const axis = await measure(stackId);

    // Population 0 with count 0 is `measured-empty`, never a refusal: the axis WAS
    // measured and the Stack is empty, and those are different facts.
    expect(axis.state).toBe("measured-empty");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
  });
});

describe("A3 — the database refuses the dangling row the axis would count", () => {
  it("rejects an unresolvable from_entity_id and leaves the report unchanged", async () => {
    const { stackId, entities } = await fixture("a3-refused", 1);
    const before = await measure(stackId);

    await withClient(freshDatabaseUrl(), async (client) => {
      await expect(insertDanglingEdge(client, stackId, entities[1])).rejects.toThrow(
        /violates foreign key constraint/,
      );
    });

    const after = await measure(stackId);

    // The refusal is real, and the graph did not move: same population, same count.
    expect(after).toEqual(before);
    expect(after.count).toBe(0);
    expect(after.population).toBe(1);
    expect(await storedEdges(stackId)).toBe(1);
  });

  it("rejects an unresolvable to_entity_id the same way", async () => {
    const { stackId, entities } = await fixture("a3-refused-to", 1);

    await withClient(freshDatabaseUrl(), async (client) => {
      await expect(
        client`
          insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
          values (${stackId}, ${entities[0]}, ${randomUUID()}, 'dangles')`,
      ).rejects.toThrow(/violates foreign key constraint/);
    });

    const axis = await measure(stackId);

    expect(axis.count).toBe(0);
    expect(axis.population).toBe(1);
    expect(await storedEdges(stackId)).toBe(1);
  });
});
