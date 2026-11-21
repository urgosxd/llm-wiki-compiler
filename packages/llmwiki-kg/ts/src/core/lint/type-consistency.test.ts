/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-consistency.test.ts
 * @description S3, A8's detector: the type values a Stack's rows actually hold, compared with
 * the type values its ontology declares, in both directions, plus S5a's single per-Stack
 * finding recording that the ontology declares no relationship type acyclic.
 *
 * ## Why the fixture varies ONE thing per case
 *
 * Both directions live in one detector, so a fixture that exercised both at once could not tell
 * a missing `warning` from a spurious `info`. Each case therefore leaves exactly one side of the
 * comparison dirty — an undeclared entity type, an undeclared relationship type, a declared
 * entity type with no row, a declared relationship type with no row — and asserts the WHOLE
 * finding list, order included, so a second finding cannot appear unnoticed.
 *
 * ## Why the ordering case is separate
 *
 * The list is the lint's public product, so its order is part of it: a caller diffing two runs
 * must not see churn because PostgreSQL returned a `type` value in a different heap order. The
 * ordering case carries both classes under one rule and requires entities before relationships
 * (class order) and subjects alphabetically inside a class.
 *
 * ## Why the unset-ontology case asserts ZERO findings rather than a refusal finding
 *
 * `readStackOntology` answers `undefined` for a Stack that declared nothing, and there is
 * nothing to compare — so the detector says nothing at all. The absence of a comparison is
 * A8's axis refusal's business (see `type-consistency-axis.test.ts`), never a finding a reader
 * would mistake for a defect in the graph.
 */
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import type { KgFinding } from "./findings.js";
import { ACYCLICITY_SUBJECT, KG_ONTOLOGY_ACYCLICITY_RULE, detectTypeConsistency } from "./type-consistency.js";

/** What one case builds: a Stack, one entity per entity type, one relationship per type. */
interface Fixture {
  readonly stackId: string;
  readonly findings: readonly KgFinding[];
}

/** The Stack's shape, stated once per case; an absent `ontology` means the column stays NULL. */
interface Spec {
  readonly ontology?: unknown;
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
}

/** S5a's finding, verbatim: one per Stack, and the only finding a clean Stack produces. */
const ACYCLICITY: KgFinding = {
  rule: "kg.ontology-acyclicity-undeclared",
  severity: "info",
  tier: "deterministic",
  class: "relationship",
  subject: "ontology:acyclicity",
  message: "no relationship type is declared acyclic, so cycle validation is unavailable",
};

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

/** Build the Stack a case describes and run the detector over it. */
async function lint(slug: string, spec: Spec): Promise<Fixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const db = createDatabase(client);
    if (spec.ontology !== undefined) {
      // The column is jsonb: `JSON.stringify(...)::jsonb` is the idiom the routes write it with
      // (`stacks.ts`, `ontologyFragment`), and a jsonb STRING instead of an object violates
      // `valid_ontology_is_object` — which is how this fixture failed when written another way.
      await db.execute(
        sql`update stacks set ontology = ${JSON.stringify(spec.ontology)}::jsonb where id = ${stackId}`,
      );
    }
    const entityIds = await entityRows(client, stackId, spec.entityTypes);
    await relationshipRows(client, stackId, entityIds, spec.relationshipTypes);
    const findings = await detectTypeConsistency(db, stackId);
    return { stackId, findings };
  });
}

describe("A8 — a type the rows use and the ontology does not declare, entity class", () => {
  it("reports an undeclared ENTITY type as a warning naming the type, in the entity class", async () => {
    const fixture = await lint("lint-undeclared-entity", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ALIEN_CONSTRUCT"],
      relationshipTypes: ["SUPPLIES"],
    });

    expect(fixture.findings).toEqual([
      ACYCLICITY,
      {
        rule: "kg.type-undeclared",
        severity: "warning",
        tier: "deterministic",
        class: "entity",
        subject: "ALIEN_CONSTRUCT",
        message: 'entity type "ALIEN_CONSTRUCT" is not declared in the index ontology',
      },
      {
        rule: "kg.type-unused",
        severity: "info",
        tier: "deterministic",
        class: "entity",
        subject: "COMPANY",
        message: 'ontology declares entity type "COMPANY" but no entity in this index uses it',
      },
    ]);
  });
});

describe("A8 — a type the rows use and the ontology does not declare, relationship class", () => {
  it("reports an undeclared RELATIONSHIP type as a warning, in the relationship class", async () => {
    const fixture = await lint("lint-undeclared-relationship", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["DRIVES"],
    });

    expect(fixture.findings).toEqual([
      ACYCLICITY,
      {
        rule: "kg.type-undeclared",
        severity: "warning",
        tier: "deterministic",
        class: "relationship",
        subject: "DRIVES",
        message: 'relationship type "DRIVES" is not declared in the index ontology',
      },
      {
        rule: "kg.type-unused",
        severity: "info",
        tier: "deterministic",
        class: "relationship",
        subject: "SUPPLIES",
        message: 'ontology declares relationship type "SUPPLIES" but no relationship in this index uses it',
      },
    ]);
  });
});

describe("A8 — a type the ontology declares and the rows never use", () => {
  it("reports an unused declared ENTITY type as info, over a Stack with nothing undeclared", async () => {
    const fixture = await lint("lint-unused-entity", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
    });

    expect(fixture.findings).toEqual([
      ACYCLICITY,
      {
        rule: "kg.type-unused",
        severity: "info",
        tier: "deterministic",
        class: "entity",
        subject: "COMPANY",
        message: 'ontology declares entity type "COMPANY" but no entity in this index uses it',
      },
    ]);
  });

  it("reports an unused declared RELATIONSHIP type as info, naming that class", async () => {
    const fixture = await lint("lint-unused-relationship", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES", "EMPLOYS"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
    });

    expect(fixture.findings).toEqual([
      ACYCLICITY,
      {
        rule: "kg.type-unused",
        severity: "info",
        tier: "deterministic",
        class: "relationship",
        subject: "EMPLOYS",
        message: 'ontology declares relationship type "EMPLOYS" but no relationship in this index uses it',
      },
    ]);
  });
});

describe("A8 — determinism: one order, whatever the rows say", () => {
  it("orders by rule, then class, then subject, and never by row arrival", async () => {
    const fixture = await lint("lint-order", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ZEBRA", "ALIEN"],
      relationshipTypes: ["WEIRD"],
    });

    expect(fixture.findings.map((finding) => [finding.rule, finding.class, finding.subject])).toEqual([
      ["kg.ontology-acyclicity-undeclared", "relationship", "ontology:acyclicity"],
      ["kg.type-undeclared", "entity", "ALIEN"],
      ["kg.type-undeclared", "entity", "ZEBRA"],
      ["kg.type-undeclared", "relationship", "WEIRD"],
      ["kg.type-unused", "entity", "ORGANIZATION"],
      ["kg.type-unused", "relationship", "SUPPLIES"],
    ]);
  });
});

describe("S5a — the ontology's silence about acyclicity is ONE finding per Stack", () => {
  it("emits exactly one acyclicity finding however many relationship types the Stack holds", async () => {
    const fixture = await lint("lint-acyclicity-once", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES", "EMPLOYS", "OWNS"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES", "EMPLOYS", "OWNS"],
    });

    const silence = fixture.findings.filter(
      (finding) => finding.rule === "kg.ontology-acyclicity-undeclared",
    );
    expect(silence).toEqual([ACYCLICITY]);
    // One per Stack, never one per type: the three relationship types above are declared and
    // used, so nothing else may appear in this list.
    expect(fixture.findings).toEqual([ACYCLICITY]);
  });

  it("serves S5a's rule id and subject as constants, byte-identical to the finding above", () => {
    // `ACYCLICITY` above is the VERBATIM pin a reader can check without trusting the code. These
    // two assertions tie the constants a caller imports to those same bytes, so a reworded rule id
    // or subject cannot leave a stale constant behind while every other test stays green.
    expect(KG_ONTOLOGY_ACYCLICITY_RULE).toBe("kg.ontology-acyclicity-undeclared");
    expect(ACYCLICITY_SUBJECT).toBe("ontology:acyclicity");
  });
});

describe("A8 — a Stack that declared no ontology", () => {
  it("emits NO finding at all, not even an acyclicity one", async () => {
    const fixture = await lint("lint-unset-ontology", {
      entityTypes: ["ALIEN_CONSTRUCT", "ORGANIZATION"],
      relationshipTypes: ["DRIVES"],
    });

    expect(fixture.findings).toEqual([]);
  });
});
