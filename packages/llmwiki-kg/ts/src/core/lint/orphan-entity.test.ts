/**
 * @file packages/llmwiki-kg/ts/src/core/lint/orphan-entity.test.ts
 * @description S7, A5's detector: every entity of one Stack that no relationship row names on
 * either side, as a finding naming the entity — the one rule the orphan axis measures.
 *
 * ## Why the direction case is the load-bearing one
 *
 * `ontology_relationships` is DIRECTED: `from_entity_id` and `to_entity_id` are two separate
 * foreign keys into `ontology_entities` (`db/schema.sql:185-186`), so an entity that is only
 * ever the target of an edge is connected, and one that is only ever its source is connected
 * too. A predicate that looked at one column would not report a smaller list — it would report
 * the graph upside down, turning every sink into an orphan while every source looked clean. The
 * case below stores one edge and requires both of its endpoints to be absent from the findings.
 *
 * ## Why the stack-scope case exists
 *
 * The two endpoint columns are foreign keys into `ontology_entities(id)`, not into the pair
 * `(stack_id, id)`, so a relationship row stored under ANOTHER Stack can name this Stack's
 * entity. It must not count as a connection: the predicate carries
 * `relationship.stack_id = entity.stack_id` for exactly that reason, and the ported `not exists`
 * is the one place that condition can be lost.
 *
 * ## Why the ordering case is separate
 *
 * The finding list is the lint's public product, so its order is part of it: a caller diffing
 * two runs must not see churn because PostgreSQL returned a name in a different heap order. The
 * case therefore names its orphans out of alphabetical order and requires the ordered list.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import type { KgFinding } from "./findings.js";
import { KG_ORPHAN_ENTITY_RULE, detectOrphanEntities } from "./orphan-entity.js";

/** The rule id S7 names for A5, pinned VERBATIM. */
const PINNED_RULE = "kg.orphan-entity";

/** The finding for an entity nothing touches, in the exact words the rule emits. */
function orphan(name: string): KgFinding {
  return {
    rule: PINNED_RULE,
    severity: "info",
    tier: "deterministic",
    class: "entity",
    subject: name,
    message: `entity "${name}" has no relationship in this index`,
  };
}

/** Insert one entity per name, in order, so a pair can name its endpoints by position. */
async function entityIds(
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
    if (id === undefined) throw new Error(`entity insert lost ${name}`);
    ids.push(id);
  }
  return ids;
}

/** Store one edge per `[fromIndex, toIndex]` pair, under `stackId`. */
async function edges(
  client: Sql,
  stackId: string,
  ids: readonly string[],
  pairs: readonly (readonly [number, number])[],
): Promise<void> {
  for (const [index, [fromIndex, toIndex]] of pairs.entries()) {
    const from = ids[fromIndex];
    const to = ids[toIndex];
    if (from === undefined || to === undefined) {
      throw new Error(`a fixture never inserted entity ${String(fromIndex)} or ${String(toIndex)}`);
    }
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, ${`links-${String(index)}`})`;
  }
}

/** Build the Stack a case describes and run the detector over it. */
async function lint(
  slug: string,
  names: readonly string[],
  pairs: readonly (readonly [number, number])[],
): Promise<readonly KgFinding[]> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const ids = await entityIds(client, stackId, names);
    await edges(client, stackId, ids, pairs);
    return await detectOrphanEntities(createDatabase(client), stackId);
  });
}

describe("A5 — an entity no relationship row names, on either side", () => {
  it("reports it as an info entity finding naming the entity, in the rule's exact words", async () => {
    const findings = await lint(
      "lint-orphan-positive",
      ["Billing Service", "Payment Gateway", "Ledger"],
      [[0, 1]],
    );

    expect(findings).toEqual([orphan("Ledger")]);
    expect(findings[0]?.rule).toBe(KG_ORPHAN_ENTITY_RULE);
  });

  it("counts BOTH endpoint columns, so either side of one edge is a connection", async () => {
    const findings = await lint(
      "lint-orphan-directions",
      ["Billing Service", "Payment Gateway"],
      [[0, 1]],
    );

    // Billing Service is only ever `from_entity_id`, Payment Gateway only ever `to_entity_id`.
    expect(findings).toEqual([]);
  });
});

describe("A5 — determinism: one order, whatever the rows say", () => {
  it("orders the findings by rule, class and subject, and never by row arrival", async () => {
    const findings = await lint(
      "lint-orphan-order",
      ["Zebra", "Alias", "Middle"],
      [],
    );

    expect(findings.map((finding) => finding.subject)).toEqual(["Alias", "Middle", "Zebra"]);
    expect(findings).toEqual([orphan("Alias"), orphan("Middle"), orphan("Zebra")]);
  });
});

describe("A5 — the Stack is the scope of the connection", () => {
  it("does not let another Stack's relationship row save an entity from being an orphan", async () => {
    const findings = await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "lint-orphan-scope-home");
      const [home] = await entityIds(client, stackId, ["Ledger"]);
      const otherStackId = await newStack(client, "lint-orphan-scope-other");
      const source = await entityIds(client, otherStackId, ["Billing Service"]);
      if (home === undefined || source[0] === undefined) throw new Error("fixture lost an entity");
      await client`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${otherStackId}, ${source[0]}, ${home}, 'foreign-edge')`;
      return await detectOrphanEntities(createDatabase(client), stackId);
    });

    expect(findings).toEqual([orphan("Ledger")]);
  });
});
