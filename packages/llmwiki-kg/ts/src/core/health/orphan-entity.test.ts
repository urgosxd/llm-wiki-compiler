/**
 * @file packages/llmwiki-kg/ts/src/core/health/orphan-entity.test.ts
 * @description A5, orphan entity: how many entities in one Stack appear in no relationship
 * row on EITHER side — measured over a named population, with every orphan named, and with no
 * severity field anywhere (S6).
 *
 * ## Why the direction pin is the load-bearing case
 *
 * `ontology_relationships` is DIRECTED: `from_entity_id` and `to_entity_id` are two separate
 * foreign keys into `ontology_entities` (`db/schema.sql:185-186`), so an entity that is only
 * ever the target of an edge is connected. A count that forgets either side does not report a
 * smaller number — it reports the graph upside down: every sink entity becomes an orphan while
 * every source looks fine. So the case below builds one edge and requires the from-endpoint
 * and the to-endpoint to be equally NON-orphan, and the third, edgeless entity to be the only
 * finding.
 *
 * ## Why the population pin needs a rejected entity with NO edges
 *
 * The population is every `ontology_entities` row in the Stack: the report states its figures
 * before any verdict filter and leaves the split to the class-composition axes, so a rejected
 * entity is an entity here. The sharpest form of that pin is a Stack whose only edgeless row is
 * a REJECTED one — the populated harness, exactly — where an axis that kept a verdict filter
 * reports silence over 4 rows and the unfiltered rule reports 1 orphan of 5.
 *
 * ## Why there is nothing to exclude from the edge side either
 *
 * The definition is "zero rows in `ontology_relationships` on either side", so the existence
 * test takes ANY row of that table in the Stack, whatever its verdict: an entity whose only
 * edge was REFUSED still appears in the graph, and A4 is where a refused edge is reported.
 * Filtering edges here would count one row as both a composition finding and an orphan, and
 * would make two records of one report disagree about whether the same row exists.
 *
 * ## No severity, and no reason either
 *
 * The shared record has no severity field and its `state` union is closed (S6), so this suite
 * pins the ABSENCE: an axis whose ruling is "an observation, not a defect" must not grow a
 * field that claims one, and it supplies no `reason` because nothing about the count itself
 * needs explaining.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  createPopulatedStack,
  divergedTables,
  fingerprintStackTables,
} from "./health-harness.js";
import {
  ORPHAN_ENTITY_AXIS,
  ORPHAN_ENTITY_POPULATION_LABEL,
  measureOrphanEntities,
} from "./orphan-entity.js";

/**
 * The denominator sentence, pinned VERBATIM: it names the class it counted, in words.
 *
 * Written out here rather than compared with itself — the label is the only place the record
 * says WHICH class it counted, so editing the module and editing this string must be one act.
 */
const PINNED_POPULATION_LABEL =
  "ontology entities in this Stack, every verdict class, counted once each and checked for a " +
  "relationship row on either side";

/** The reason a rejected entity carries; one of the four the CHECK admits. */
const ENTITY_REASON = "UNKNOWN_ENTITY_TYPE";

/** Run the axis over a Stack, the way the route will: one connection, one handle. */
async function measure(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureOrphanEntities(createDatabase(client), stackId),
  );
}

/** Insert one accepted entity and return its id. */
async function acceptedEntity(client: Sql, stackId: string, name: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, ${name}, 'SYSTEM') returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`entity insert lost ${name}`);
  return id;
}

/** Insert one rejected entity and return its id: a candidate ontology validation refused. */
async function rejectedEntity(client: Sql, stackId: string, name: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type, ontology_verdict, ontology_rejection_reason)
    values (${stackId}, ${name}, 'SYSTEM', 'rejected', ${ENTITY_REASON}) returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`rejected entity insert lost ${name}`);
  return id;
}

/** Insert one directed edge and return its id. */
async function link(
  client: Sql,
  stackId: string,
  from: string,
  to: string,
  type: string,
): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
    values (${stackId}, ${from}, ${to}, ${type}) returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`relationship insert lost the edge ${type}`);
  return id;
}

/**
 * Insert one directed edge the ontology REFUSED, and return its id.
 *
 * `ontology_rejection_reason` is mandatory for a rejected row: the table's CHECK ties the two
 * together (`(ontology_verdict = 'rejected') = (ontology_rejection_reason is not null)`), so a
 * rejected edge without a reason cannot even be stored.
 */
async function rejectedLink(
  client: Sql,
  stackId: string,
  from: string,
  to: string,
  type: string,
): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, ontology_verdict, ontology_rejection_reason)
    values (${stackId}, ${from}, ${to}, ${type}, 'rejected', 'UNKNOWN_RELATIONSHIP_TYPE')
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`rejected relationship insert lost the edge ${type}`);
  return id;
}

/** Every entity id the fixture created, by the name it was created with. */
type EntityIds = Readonly<Record<string, string>>;

/**
 * Build one Stack holding exactly the entities and edges a case names.
 *
 * A fresh Stack per case, so an exact population assertion cannot be spoiled by another
 * case's rows — several suites share one test database and only the Stack id scopes them.
 *
 * @param slug - Name of the Stack; visible in a failure message.
 * @param entities - Each entity's name and verdict, in creation order.
 * @param edges - Directed edges as `[fromName, toName]`, linked in creation order.
 * @returns The Stack id and the ids of everything created, keyed by name.
 */
async function graphFixture(
  slug: string,
  entities: readonly { readonly name: string; readonly verdict: "accepted" | "rejected" }[],
  edges: readonly (readonly [string, string])[],
): Promise<{ readonly stackId: string; readonly ids: EntityIds }> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const ids: Record<string, string> = {};
    for (const entity of entities) {
      ids[entity.name] =
        entity.verdict === "accepted"
          ? await acceptedEntity(client, stackId, entity.name)
          : await rejectedEntity(client, stackId, entity.name);
    }
    for (const [index, [fromName, toName]] of edges.entries()) {
      const from = ids[fromName];
      const to = ids[toName];
      if (from === undefined || to === undefined) {
        throw new Error(`edge "${fromName}" -> "${toName}" names an entity the fixture never created`);
      }
      await link(client, stackId, from, to, `links-${String(index)}`);
    }
    return { stackId, ids };
  });
}

/** The entity id a fixture created under `name`, refusing a name it never used. */
function idOf(ids: EntityIds, name: string): string {
  const id = ids[name];
  if (id === undefined) throw new Error(`the fixture created no entity named ${name}`);
  return id;
}

describe("A5 — orphan entity: the finding, named beside its denominator", () => {
  it("names the edgeless entity beside the population it was measured over", async () => {
    const { stackId, ids } = await graphFixture(
      "a5-positive",
      [
        { name: "Billing Service", verdict: "accepted" },
        { name: "Payment Gateway", verdict: "accepted" },
        { name: "Ledger", verdict: "accepted" },
      ],
      [["Billing Service", "Payment Gateway"]],
    );

    const axis = await measure(stackId);

    expect(axis.axis).toBe("A5-orphan-entity");
    expect(axis.axis).toBe(ORPHAN_ENTITY_AXIS);
    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(1);
    // Three entities, one edge: the count travels beside its denominator (S3).
    expect(axis.population).toBe(3);
    // The finding is NAMED, never only numbered (S4): the entity id, and a detail a reader
    // can act on without a second query.
    expect(axis.items).toHaveLength(1);
    expect(axis.items[0]?.id).toBe(idOf(ids, "Ledger"));
    expect(axis.items[0]?.detail).toContain("Ledger");
    expect(axis.items[0]?.detail).toContain("no relationship row on either side");
  });
});

describe("A5 — orphan entity: what counts as connected", () => {
  it("counts both directions, so an entity reachable only as to_entity_id is no orphan", async () => {
    const { stackId, ids } = await graphFixture(
      "a5-directions",
      [
        { name: "Billing Service", verdict: "accepted" },
        { name: "Payment Gateway", verdict: "accepted" },
        { name: "Ledger", verdict: "accepted" },
      ],
      [["Billing Service", "Payment Gateway"]],
    );

    const axis = await measure(stackId);

    const reported = axis.items.map((item) => item.id);
    // Payment Gateway is reached ONLY as `to_entity_id`; Billing Service ONLY as
    // `from_entity_id`. Both are connected, and a one-sided count would flip one of them.
    expect(reported).not.toContain(idOf(ids, "Payment Gateway"));
    expect(reported).not.toContain(idOf(ids, "Billing Service"));
    expect(reported).toEqual([idOf(ids, "Ledger")]);
    expect(axis.count).toBe(1);
    expect(axis.population).toBe(3);
  });

  it("reports silence over a Stack whose every entity has an edge", async () => {
    const { stackId } = await graphFixture(
      "a5-clean",
      [
        { name: "Billing Service", verdict: "accepted" },
        { name: "Payment Gateway", verdict: "accepted" },
      ],
      [["Billing Service", "Payment Gateway"]],
    );

    const axis = await measure(stackId);

    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(0);
    // Silence with its population: 0 of 2, not "0 of nothing".
    expect(axis.population).toBe(2);
    expect(axis.items).toEqual([]);
  });
});

describe("A5 — orphan entity: a refused edge is a stored edge, over any verdict", () => {
  it("treats a REFUSED edge as a connection, so neither of its endpoints is an orphan", async () => {
    // The report states the graph before any verdict filter: a refused row is a STORED row, so
    // it connects what it touches, and the refusal is A4's finding rather than this axis's
    // reason to report the same row twice. This case asserts the OPPOSITE of the filtered rule
    // it replaced — the same fixture, inverted on purpose, so the unfiltered rule is pinned.
    const { stackId, ids } = await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "a5-rejected-edge");
      const billing = await acceptedEntity(client, stackId, "Billing Service");
      const payment = await acceptedEntity(client, stackId, "Payment Gateway");
      const ledger = await acceptedEntity(client, stackId, "Ledger");
      // The only edge touching Billing Service is refused; Payment Gateway also carries an
      // accepted edge, so the two entities differ in exactly the property under test.
      await rejectedLink(client, stackId, billing, payment, "refused-links");
      await link(client, stackId, payment, ledger, "links-0");
      return {
        stackId,
        ids: { "Billing Service": billing, "Payment Gateway": payment, Ledger: ledger },
      };
    });

    const axis = await measure(stackId);

    // Billing Service is named by a refused relationship row, which is enough: it is in the
    // stored graph. Only entities no row touches at all are orphans, and there are none here.
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(3);
    expect(axis.items).toEqual([]);
    expect(axis.items.map((item) => item.id)).not.toContain(idOf(ids, "Billing Service"));
  });

  it("counts a rejected entity in the population, and reports it as an orphan when nothing touches it", async () => {
    // The populated harness Stack carries one ACCEPTED entity per edge and one REJECTED entity
    // with no edge at all. No verdict filter is applied, so the population is all five rows and
    // the rejected one is the single orphan — the exact opposite of the filtered rule this
    // case used to pin, over the same fixture.
    const stack = await createPopulatedStack("a5-population");

    const axis = await measure(stack.stackId);

    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(1);
    expect(axis.population).toBe(5);
    expect(axis.items.map((item) => item.id)).toEqual([stack.rejectedEntityId]);
    expect(axis.items[0]?.detail).toContain("Rejected Entity");
  });
});

describe("A5 — orphan entity: the empty measurement, and the record's shape", () => {
  it("measures nothing as a measurement of nothing when the Stack has no entity at all", async () => {
    const { stackId } = await graphFixture("a5-empty", [], []);

    const axis = await measure(stackId);

    // No entity row at all: an empty population is `measured-empty` — a real measurement of
    // nothing, never a refusal. A Stack whose only entity is REJECTED is no longer this case,
    // because no verdict filter is applied and that row is a measurement of 1.
    expect(axis.state).toBe("measured-empty");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
    expect(axis.items).toEqual([]);
  });

  it("states the class it counted in words, and carries no severity and no reason", async () => {
    const { stackId } = await graphFixture(
      "a5-label",
      [
        { name: "Billing Service", verdict: "accepted" },
        { name: "Ledger", verdict: "accepted" },
      ],
      [["Billing Service", "Ledger"]],
    );

    const axis = await measure(stackId);

    // The label names the class: entities, not relationship rows.
    expect(axis.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(axis.populationLabel).toBe(ORPHAN_ENTITY_POPULATION_LABEL);
    expect(axis.populationLabel).toMatch(/\bentities\b/);
    expect(axis.populationLabel).not.toMatch(/\brelationship rows\b/);
    // S6: there is no severity field, and this axis must not invent one — nor a `reason`
    // that would restate the state instead of explaining the count.
    expect(axis.reason).toBeUndefined();
    expect(Object.keys(axis).sort()).toEqual(
      ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
    );
  });
});

describe("A5 — orphan entity: the Stack is the scope of the count", () => {
  it("does not let another Stack's relationship row save an entity from being an orphan", async () => {
    // `from_entity_id` and `to_entity_id` are foreign keys into `ontology_entities(id)`, not
    // into the pair (stack, id), so an edge stored under another Stack CAN name this Stack's
    // entity. It must not count: the population is this Stack's entities and the edges that
    // connect them are this Stack's edges.
    const { stackId, ids } = await graphFixture(
      "a5-scope-home",
      [{ name: "Ledger", verdict: "accepted" }],
      [],
    );
    const home = idOf(ids, "Ledger");
    await withClient(freshDatabaseUrl(), async (client) => {
      const otherStackId = await newStack(client, "a5-scope-other");
      const source = await acceptedEntity(client, otherStackId, "Billing Service");
      await link(client, otherStackId, source, home, "foreign-edge");
    });

    const axis = await measure(stackId);

    expect(axis.count).toBe(1);
    expect(axis.population).toBe(1);
    expect(axis.items.map((item) => item.id)).toEqual([home]);
  });
});

describe("A5 — measuring orphans writes nothing", () => {
  it("leaves every graph table byte-identical around the measurement", async () => {
    const stack = await createPopulatedStack("a5-write-pin");

    const { before, axis, after } = await withClient(freshDatabaseUrl(), async (client) => {
      const before = await fingerprintStackTables(client, stack.stackId);
      const axis = await measureOrphanEntities(createDatabase(client), stack.stackId);
      const after = await fingerprintStackTables(client, stack.stackId);
      return { before, axis, after };
    });

    // The measurement was real, so the pin is not a statement about empty tables.
    expect(axis.population).toBe(5);
    expect(divergedTables(before, after)).toEqual([]);
    expect(after).toEqual(before);
  });
});
