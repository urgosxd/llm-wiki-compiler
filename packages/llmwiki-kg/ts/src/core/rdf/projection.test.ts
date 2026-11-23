/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/projection.test.ts
 * @description S1's pin: the RDF projection of one Stack is faithful to the rows the A9 SQL path
 * reads, and survives a round trip through the wire.
 *
 * ## Why the population is counted in SQL and compared to itself
 *
 * The failure S1 names is a projection that silently drops rows, and the only way to catch it is to
 * count the rows the database actually holds and compare that number with the projection — never
 * with a constant. A constant would agree with a fixture that stored one row fewer than its case
 * claims, and both would be wrong together. `E` (entity rows) and `R` (relationship rows) are
 * therefore read from `ontology_entities` and `ontology_relationships` filtered by `stack_id`, the
 * same predicate and the same two tables A9 reads (`core/lint/relationship-consistency.ts:103-109`,
 * `:124-126`), and every assertion in this file goes through those measured values.
 *
 * ## Why the comparison is bidirectional and then round-tripped
 *
 * Subject-set equality in both directions catches the two halves separately — a row the projection
 * lost, and a subject the projection invented. The round trip catches the third: a quad the writer
 * emits and the parser cannot read back, which is a row that is present in memory and absent on the
 * wire. `assertEquals` over sorted canonical quad keys is set equality in both directions.
 *
 * ## Why an entity type and a relationship type are two classes
 *
 * One spelling can be a declared entity type and a declared relationship type at the same time,
 * and the two vocabularies are separate. Sharing one IRI namespace made them one class — legal
 * under RDF punning, and exactly what would let a T4 shape whose `sh:targetClass` is "service"
 * report violations on an entity when it was written for a relationship, or the reverse. The case
 * pinning it seeds one spelling on both kinds and asserts two distinct, individually decodable IRIs.
 *
 * ## Why supersession and a NULL description are cases of their own
 *
 * Supersession is not deletion (`db/migration_claim_supersession.sql`), and no lint query filters
 * superseded relationships today, so a projection that dropped them would change A9 silently
 * (L2's last bullet). The NULL-description case pins the other silent-difference: an absent column
 * must produce NO triple rather than an empty literal, because an empty `ex:description` is a fact
 * the row never stated.
 */
import { Parser, Writer } from "n3";
import type { Quad } from "n3";
import { describe, expect, it } from "vitest";

import {
  type EntityRow,
  type KgAxisFixture,
  type RelationshipTriple,
  withKgAxisFixture,
} from "../../testing/kg-axis-suite.js";
import {
  ENTITY_IRI_PREFIX,
  ENTITY_TYPE_IRI_PREFIX,
  EX_DESCRIPTION,
  EX_ENTITY,
  EX_RELATIONSHIP,
  EX_FROM,
  EX_NAME,
  EX_SUPERSEDED_AT,
  EX_TO,
  KG_NAMESPACE,
  RELATIONSHIP_IRI_PREFIX,
  RELATIONSHIP_TYPE_IRI_PREFIX,
  XSD_DATE_TIME_IRI,
  entityTypeIri,
  projectStack,
  relationshipTypeIri,
} from "./projection.js";

/** The population S1 pins: the Stack's rows in the two tables A9's SQL path reads. */
const POPULATION = "the Stack's ontology_entities rows and ontology_relationships rows";

/** `rdf:type`, the one predicate the projection borrows from the RDF namespace. */
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** Written to one entity row, so a non-null description and a NULL one are both in the stack. */
const DESCRIPTION = "The registry every other row in this stack points at.";

/** Written to one relationship row: supersession is a timestamp, never a delete. */
const SUPERSEDED_AT = "2026-01-02T03:04:05Z";

/** One spelling carried by an entity row AND a relationship row: the collision this file pins. */
const SHARED_SPELLING = "service";

/** The entity rows: two declared types carry the characters an IRI has to encode. */
const ENTITIES: readonly EntityRow[] = [
  { name: "Claim one", type: "CLAIM" },
  { name: "Trial protocol", type: "Clinical Trial" },
  { name: "C# importer", type: "C# Service" },
  { name: "Registry", type: "SYSTEM" },
];

/** The relationship rows; `MENTIONS` is the one that gets superseded. */
const RELATIONSHIPS: readonly RelationshipTriple[] = [
  ["REQUIRES", 0, 3],
  ["MENTIONS", 1, 2],
  ["PRODUCES", 3, 0],
];

/** What the database itself says about the Stack, read once and never asserted as a constant. */
interface Measured {
  readonly entityIds: readonly string[];
  readonly relationshipIds: readonly string[];
  /** Entity rows whose `description` is non-null. */
  readonly described: number;
  /** Relationship rows whose `superseded_at` is non-null. */
  readonly superseded: number;
}

/**
 * Read the Stack's population straight from the two tables, in one statement.
 *
 * One statement so the ids and the two nullable-column counts are one snapshot: a second statement
 * could see a row another writer added in between and the decomposition would describe two tables.
 *
 * @param fixture - The fixture whose connection the read uses.
 * @returns The ids and nullable-column counts of {@link POPULATION}.
 */
async function measureRows(fixture: KgAxisFixture): Promise<Measured> {
  const { stackId, client } = fixture;
  const rows = await client<
    { entity_ids: string[]; relationship_ids: string[]; described: number; superseded: number }[]
  >`
    select
      array(select id::text from ontology_entities where stack_id = ${stackId} order by id)
        as entity_ids,
      array(select id::text from ontology_relationships where stack_id = ${stackId} order by id)
        as relationship_ids,
      (select count(*)::int from ontology_entities
        where stack_id = ${stackId} and description is not null) as described,
      (select count(*)::int from ontology_relationships
        where stack_id = ${stackId} and superseded_at is not null) as superseded`;
  const measured = rows[0];
  if (measured === undefined) throw new Error("the population read returned no row");
  return {
    entityIds: measured.entity_ids,
    relationshipIds: measured.relationship_ids,
    described: measured.described,
    superseded: measured.superseded,
  };
}

/** Answer `values[index]`, refusing an index the fixture never stored. */
function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`the fixture stored no row at index ${String(index)}`);
  return value;
}

/** The Stack a case seeded: the ids in INSERTION order, and the population measured afterwards. */
interface Seeded {
  /** Index `n` is `ENTITIES[n]`, which the measured, uuid-ordered list cannot promise. */
  readonly entityIds: readonly string[];
  /** Index `n` is `RELATIONSHIPS[n]`. */
  readonly relationshipIds: readonly string[];
  readonly measured: Measured;
}

/**
 * Store {@link ENTITIES} and {@link RELATIONSHIPS}, with one description and one supersession.
 *
 * The two nullable columns are written through the fixture's own connection because the shared
 * `build` protocol states one shape per row and these two columns are the shape a case varies here.
 *
 * @param fixture - The fixture to write through.
 * @returns The ids in insertion order, plus the population the database reports.
 */
async function seed(fixture: KgAxisFixture): Promise<Seeded> {
  const entityIds = await fixture.entities(ENTITIES);
  await fixture.client`
    update ontology_entities set description = ${DESCRIPTION} where id = ${at(entityIds, 3)}`;
  const relationshipIds = await fixture.relationships(entityIds, RELATIONSHIPS);
  await fixture.client`
    update ontology_relationships set superseded_at = ${SUPERSEDED_AT}
    where id = ${at(relationshipIds, 1)}`;
  return { entityIds, relationshipIds, measured: await measureRows(fixture) };
}

/** One term rendered canonically, so a parsed literal and a built one compare as data. */
function termKey(term: Quad["subject"] | Quad["object"]): string {
  if (term.termType !== "Literal") return `${term.termType}:${term.value}`;
  return `Literal:${term.value}^^${term.datatype.value}@${term.language}`;
}

/** One quad rendered canonically, so set equality is a string comparison. */
function quadKey(quad: Quad): string {
  return `${termKey(quad.subject)} ${quad.predicate.value} ${termKey(quad.object)}`;
}

/** Every quad sorted by its canonical key: two equal arrays are two equal SETS, both ways. */
function canonicallySorted(quads: readonly Quad[]): readonly string[] {
  return quads.map(quadKey).sort();
}

/** The distinct subjects under `prefix`, sorted. */
function subjectsUnder(quads: readonly Quad[], prefix: string): readonly string[] {
  const found = new Set<string>();
  for (const quad of quads) {
    if (quad.subject.value.startsWith(prefix)) found.add(quad.subject.value);
  }
  return [...found].sort();
}

/** The objects `subject` states for `predicate`, as their term values. */
function objectsOf(quads: readonly Quad[], subject: string, predicate: string): readonly string[] {
  return quads
    .filter((quad) => quad.subject.value === subject && quad.predicate.value === predicate)
    .map((quad) => quad.object.value);
}

/** The projection's quads serialised as N-Triples by `n3`'s writer. */
function toNTriples(quads: readonly Quad[]): string {
  return new Writer({ format: "N-Triples" }).quadsToString([...quads]);
}

describe("S1 — the projection is faithful to the rows the SQL path reads", () => {
  it("puts every entity and relationship row in the projection, and loses nothing round-tripped", async () => {
    await withKgAxisFixture("rdf-parity", async (fixture) => {
      const { measured } = await seed(fixture);
      const projection = await projectStack(fixture.db, fixture.stackId);
      const label = `over ${POPULATION}`;

      // The fixture's own arithmetic, pinned so a case cannot claim rows it never stored.
      expect({ entities: measured.entityIds.length, relationships: measured.relationshipIds.length })
        .toEqual({ entities: ENTITIES.length, relationships: RELATIONSHIPS.length });
      expect({ entities: projection.entityCount, relationships: projection.relationshipCount })
        .toEqual({ entities: measured.entityIds.length, relationships: measured.relationshipIds.length });

      // Bidirectional subject-set equality: nothing dropped, nothing invented.
      expect(subjectsUnder(projection.quads, ENTITY_IRI_PREFIX), label).toEqual(
        measured.entityIds.map((id) => `${ENTITY_IRI_PREFIX}${id}`).sort(),
      );
      expect(subjectsUnder(projection.quads, RELATIONSHIP_IRI_PREFIX), label).toEqual(
        measured.relationshipIds.map((id) => `${RELATIONSHIP_IRI_PREFIX}${id}`).sort(),
      );

      // The quad count decomposes exactly into per-row triples plus the two optional columns.
      expect(projection.quads.length, label).toBe(
        measured.entityIds.length * 3 +
          measured.described +
          measured.relationshipIds.length * 4 +
          measured.superseded,
      );

      // Round trip: what the writer emits is what the parser reads, set-equal both ways.
      const reparsed = new Parser({ format: "N-Triples" }).parse(toNTriples(projection.quads));
      expect(reparsed.length).toBe(projection.quads.length);
      expect(canonicallySorted(reparsed), label).toEqual(canonicallySorted(projection.quads));
    });
  });
});

describe("S1 — every declared type is a type IRI that decodes back to the stored value", () => {
  it("states every declared type as a type IRI that decodes back to the stored value", async () => {
    await withKgAxisFixture("rdf-types", async (fixture) => {
      await seed(fixture);
      const projection = await projectStack(fixture.db, fixture.stackId);
      const types = new Set(ENTITIES.map((row) => row.type ?? "SYSTEM"));

      for (const type of types) {
        const iri = entityTypeIri(type).value;
        expect(iri.startsWith(ENTITY_TYPE_IRI_PREFIX)).toBe(true);
        expect(decodeURIComponent(iri.slice(ENTITY_TYPE_IRI_PREFIX.length))).toBe(type);
        expect(
          projection.quads.some(
            (quad) => quad.predicate.value === RDF_TYPE && quad.object.value === iri,
          ),
        ).toBe(true);
      }
    });
  });
});

describe("S1 — a column that is absent states no triple", () => {
  it("gives a NULL-description entity its name and both types, and fabricates no description", async () => {
    await withKgAxisFixture("rdf-drop-guard", async (fixture) => {
      const { entityIds } = await seed(fixture);
      const projection = await projectStack(fixture.db, fixture.stackId);
      const bare = `${ENTITY_IRI_PREFIX}${at(entityIds, 0)}`;
      const described = `${ENTITY_IRI_PREFIX}${at(entityIds, 3)}`;

      expect(objectsOf(projection.quads, bare, EX_NAME)).toEqual(["Claim one"]);
      expect(objectsOf(projection.quads, bare, EX_DESCRIPTION)).toEqual([]);
      expect(
        objectsOf(projection.quads, bare, RDF_TYPE),
      ).toEqual([`${KG_NAMESPACE}Entity`, entityTypeIri("CLAIM").value]);

      expect(objectsOf(projection.quads, described, EX_DESCRIPTION)).toEqual([DESCRIPTION]);
    });
  });
});

describe("S1 — supersession is not deletion", () => {
  it("keeps a superseded relationship row and stamps it with `ex:supersededAt`", async () => {
    await withKgAxisFixture("rdf-superseded", async (fixture) => {
      const { relationshipIds, measured } = await seed(fixture);
      const projection = await projectStack(fixture.db, fixture.stackId);
      const superseded = `${RELATIONSHIP_IRI_PREFIX}${at(relationshipIds, 1)}`;
      const current = `${RELATIONSHIP_IRI_PREFIX}${at(relationshipIds, 0)}`;

      expect(subjectsUnder(projection.quads, RELATIONSHIP_IRI_PREFIX)).toContain(superseded);
      expect(objectsOf(projection.quads, current, EX_SUPERSEDED_AT)).toEqual([]);

      const stamped = projection.quads.filter(
        (quad) => quad.subject.value === superseded && quad.predicate.value === EX_SUPERSEDED_AT,
      );
      expect(stamped.length).toBe(1);
      const object = stamped[0]?.object;
      if (object === undefined || object.termType !== "Literal") {
        throw new Error("ex:supersededAt was not stated as a literal");
      }
      // An `xsd:dateTime` whose lexical form is a dateTime: a false datatype claim would make every
      // later SHACL datatype check report a violation the row does not have.
      expect(object.datatype.value).toBe(XSD_DATE_TIME_IRI);
      expect(object.value).toMatch(/^2026-01-02T03:04:05(\.\d{1,6})?Z$/);

      // One stamp per superseded row and none else, measured against the column itself.
      expect(
        projection.quads.filter((quad) => quad.predicate.value === EX_SUPERSEDED_AT).length,
      ).toBe(measured.superseded);
    });
  });
});

describe("S1 — an entity type and a relationship type are different classes", () => {
  it("gives one spelling two distinct class IRIs, each decoding back to it", async () => {
    await withKgAxisFixture("rdf-type-collision", async (fixture) => {
      const entityIds = await fixture.entities([
        { name: "Billing service", type: SHARED_SPELLING },
        { name: "Orders service", type: "SYSTEM" },
      ]);
      const relationshipIds = await fixture.relationships(entityIds, [[SHARED_SPELLING, 0, 1]]);
      const projection = await projectStack(fixture.db, fixture.stackId);
      const entity = `${ENTITY_IRI_PREFIX}${at(entityIds, 0)}`;
      const relationship = `${RELATIONSHIP_IRI_PREFIX}${at(relationshipIds, 0)}`;

      const entityClass = objectsOf(projection.quads, entity, RDF_TYPE).filter(
        (iri) => iri !== EX_ENTITY,
      );
      const relationshipClass = objectsOf(projection.quads, relationship, RDF_TYPE).filter(
        (iri) => iri !== EX_RELATIONSHIP,
      );
      expect(entityClass.length).toBe(1);
      expect(relationshipClass.length).toBe(1);

      // The defect: one spelling, one shared namespace, so an entity and a relationship with the
      // same declared type land in the SAME class — and a T4 shape targeting that class reaches
      // both kinds of node.
      expect(entityClass[0]).not.toBe(relationshipClass[0]);

      // Both stay reversible: each IRI's last path segment decodes back to the stored spelling.
      for (const iri of [entityClass[0], relationshipClass[0]]) {
        if (iri === undefined) throw new Error("a class IRI is missing");
        expect(decodeURIComponent(iri.slice(iri.lastIndexOf("/") + 1))).toBe(SHARED_SPELLING);
      }
    });
  });
});

describe("S1 — a declared type survives the IRI encoding", () => {
  it("encodes a space and a hash reversibly, under one namespace per node kind", () => {
    expect(entityTypeIri("Clinical Trial").value).toBe(
      `${ENTITY_TYPE_IRI_PREFIX}Clinical%20Trial`,
    );
    expect(entityTypeIri("C# Service").value).toBe(`${ENTITY_TYPE_IRI_PREFIX}C%23%20Service`);
    expect(relationshipTypeIri("C# Service").value).toBe(
      `${RELATIONSHIP_TYPE_IRI_PREFIX}C%23%20Service`,
    );
    const stated = [
      [entityTypeIri("Clinical Trial").value, ENTITY_TYPE_IRI_PREFIX, "Clinical Trial"],
      [entityTypeIri("C# Service").value, ENTITY_TYPE_IRI_PREFIX, "C# Service"],
      [relationshipTypeIri("Clinical Trial").value, RELATIONSHIP_TYPE_IRI_PREFIX, "Clinical Trial"],
      [relationshipTypeIri("C# Service").value, RELATIONSHIP_TYPE_IRI_PREFIX, "C# Service"],
    ] as const;
    for (const [iri, prefix, type] of stated) {
      expect(iri.startsWith(prefix)).toBe(true);
      expect(decodeURIComponent(iri.slice(prefix.length))).toBe(type);
    }
  });

  it("carries both endpoints of a relationship as entity IRIs", async () => {
    await withKgAxisFixture("rdf-endpoints", async (fixture) => {
      const { entityIds, relationshipIds } = await seed(fixture);
      const projection = await projectStack(fixture.db, fixture.stackId);
      const edge = `${RELATIONSHIP_IRI_PREFIX}${at(relationshipIds, 0)}`;

      expect(objectsOf(projection.quads, edge, EX_FROM)).toEqual([
        `${ENTITY_IRI_PREFIX}${at(entityIds, 0)}`,
      ]);
      expect(objectsOf(projection.quads, edge, EX_TO)).toEqual([
        `${ENTITY_IRI_PREFIX}${at(entityIds, 3)}`,
      ]);
      expect(objectsOf(projection.quads, edge, RDF_TYPE)).toEqual([
        `${KG_NAMESPACE}Relationship`,
        relationshipTypeIri("REQUIRES").value,
      ]);
    });
  });
});

describe("S1 — the projection is read-only", () => {
  it("emits the same quads on a second call, whatever the Stack holds", async () => {
    await withKgAxisFixture("rdf-idempotent", async (fixture) => {
      const { measured } = await seed(fixture);
      const first = await projectStack(fixture.db, fixture.stackId);
      const second = await projectStack(fixture.db, fixture.stackId);

      expect(canonicallySorted(second.quads)).toEqual(canonicallySorted(first.quads));
      // Read-only measured, not promised: the rows are still exactly where they were.
      expect(await measureRows(fixture)).toEqual(measured);
    });
  });
});
