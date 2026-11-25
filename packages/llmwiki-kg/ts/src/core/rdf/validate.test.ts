/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/validate.test.ts
 * @description The shapes engine adapter's pin: what it emits for each kind of row, in the exact
 * words A9 emits today, with the engine and the assumption named in the finding.
 *
 * ## Why the sentences are pinned as literals here
 *
 * A9's sentence is stated ONCE, in `core/rdf/rules.ts`, and this suite pins it against a LITERAL:
 * the one remaining copy is the one a consumer reads, so a paraphrase that crept into the builder
 * would fail here rather than in somebody's dashboard. The differential that compared the sentence
 * against the deleted TypeScript implementation is gone with that implementation; what holds the
 * wording now is this literal and the detector's own contract in
 * `core/lint/relationship-consistency.test.ts`.
 *
 * ## Why the grouping has a case of its own
 *
 * A9 emits one finding per relationship type and pair of endpoint types, never one per row and
 * never one per side. A shapes engine emits one result per focus node and PATH, so a row violating
 * both its domain and its range arrives as two results that must become one finding, and two rows
 * joining the same pair arrive as two results that must become one finding as well. Both cases are
 * here because both are places a mapping can quietly disagree with the rule it replaced.
 */
import { describe, expect, it } from "vitest";
import { DataFactory } from "n3";
import type { Quad } from "n3";

import { threatOf } from "@repo/foundation";

import type { KgFinding } from "../lint/findings.js";
import { detectRelationshipConsistency } from "../lint/relationship-consistency.js";
import { validateOntology } from "../ontology.js";
import type { EntityRow, KgAxisFixture, RelationshipTriple } from "../../testing/kg-axis-suite.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import {
  CORPUS_ONTOLOGY,
  FREE_FORM_RELATIONSHIP_TYPE,
  FREE_FORM_TYPE,
  RETIRED_AT,
  seedDifferentialCorpus,
  type SeededCorpus,
} from "./differential-corpus.js";
import { EX_FROM, EX_TO, RDF_TYPE_IRI, entityIri, entityTypeIri, relationshipIri, relationshipTypeIri } from "./projection.js";
import { validateRelationshipsWithShapes, validateWithShapes, type ShaclOutcome } from "./validate.js";

/** S4's rule id, which the migrated engine must keep: a consumer filters on it. */
const RULE = "kg.relationship-domain-range";

/** The rule the adapter reports an unresolvable shapes result under, pinned as a literal too. */
const UNATTRIBUTED_RULE = "kg.relationship-unattributed-result";

/** The exact sentence A9 emits for one forbidden pair — the adapter must not paraphrase it. */
const REQUIRES_DOMAIN_VIOLATION =
  'relationship type "REQUIRES" connects PERSON to SYSTEM, which the ontology does not permit: ' +
  '"REQUIRES" allows domains [COMPANY] and ranges [SYSTEM]';

/** The same sentence for the corpus' range violation. */
const REQUIRES_RANGE_VIOLATION =
  'relationship type "REQUIRES" connects COMPANY to CLAIM, which the ontology does not permit: ' +
  '"REQUIRES" allows domains [COMPANY] and ranges [SYSTEM]';

/** And for the superseded row, which is still read (L2). */
const APPROVES_VIOLATION =
  'relationship type "APPROVES" connects COMPANY to CLAIM, which the ontology does not permit: ' +
  '"APPROVES" allows domains [PERSON] and ranges [CLAIM]';

/**
 * The fields of a finding except `engine`, `assumption` and `message`: the ones the migration must
 * not move, and the ones it must relabel.
 *
 * @param finding - A finding from the shapes engine.
 * @returns The labelled projection of it.
 */
function labelOf(finding: KgFinding) {
  return {
    rule: finding.rule,
    class: finding.class,
    severity: finding.severity,
    tier: finding.tier,
    engine: finding.engine,
    // A shape states what the graph requires and did not find: absence is evidence. Calling this
    // `open-world` would say the missing value may be elsewhere, which no shape claims.
    assumption: finding.assumption,
  };
}

/** The one label every finding of this rule carries. */
const EXPECTED_LABEL = {
  rule: RULE,
  class: "relationship",
  severity: "warning",
  tier: "deterministic",
  engine: "deterministic",
  assumption: "closed-world",
} as const;

/** What one adapter makes of a Stack: the findings and the raw report they were grouped from. */
async function onCorpus(fixture: KgAxisFixture) {
  return await validateRelationshipsWithShapes(fixture.db, fixture.stackId);
}

/**
 * Seed the corpus and retire the row it designates — two steps, both of them the TEST's.
 *
 * The corpus DESCRIBES which edge must no longer be current and names the row it means; the write
 * is issued here, because a fixture living in the production tree must not be the statement the
 * served health sentence denies. Exactly one row is retired, as before.
 *
 * @param fixture - The fixture whose Stack receives the rows.
 * @returns The seeded corpus, so a case can name a row it wants to look at.
 */
async function seedCorpus(fixture: KgAxisFixture): Promise<SeededCorpus> {
  const seeded = await seedDifferentialCorpus(fixture);
  await fixture.client`
    update ontology_relationships set superseded_at = ${RETIRED_AT}
    where id = ${seeded.retiredRelationshipId}`;
  return seeded;
}

/** The distinct (rule, class, subject, message, severity, tier) tuples, in report order. */
function shapesOf(findings: readonly KgFinding[]): readonly string[] {
  return findings.map(
    (finding) =>
      `${finding.rule}|${finding.class}|${finding.subject}|${finding.severity}|${finding.tier}|${finding.message}`,
  );
}

/**
 * The quads the projection states for one Stack of relationships, built without a database.
 *
 * The point of the case that uses this is that the engine reads QUADS: a graph handed to it from
 * anywhere, including memory, is judged the same way, and no call of it opens a connection.
 *
 * @param edges - One `[type, from type, to type]` triple per relationship row.
 * @returns The quads `projection.ts` would state for those rows.
 */
function stackQuads(
  edges: readonly (readonly [string, string, string])[],
): readonly Quad[] {
  const { namedNode, quad } = DataFactory;
  const quads: Quad[] = [];
  for (const [index, [type, fromType, toType]] of edges.entries()) {
    const from = `e${index}-from`;
    const to = `e${index}-to`;
    quads.push(quad(entityIri(from), namedNode(RDF_TYPE_IRI), entityTypeIri(fromType)));
    quads.push(quad(entityIri(to), namedNode(RDF_TYPE_IRI), entityTypeIri(toType)));
    const edge = relationshipIri(`r${index}`);
    quads.push(quad(edge, namedNode(RDF_TYPE_IRI), relationshipTypeIri(type)));
    quads.push(quad(edge, namedNode(EX_FROM), entityIri(from)));
    quads.push(quad(edge, namedNode(EX_TO), entityIri(to)));
  }
  return quads;
}

/**
 * Store one pair under the corpus' declaration and hand the Stack to the engine.
 *
 * Both collapse cases below open the same way — the declaration, the rows, the engine — and the
 * rows are the only thing that differs between them, so the rows are the only arguments.
 *
 * @param fixture - The fixture whose Stack receives the rows.
 * @param entities - The entity rows to store, in the order the edges index them.
 * @param edges - One `[type, from index, to index]` triple per relationship row.
 * @returns The engine's outcome for that Stack.
 */
async function judgePair(
  fixture: KgAxisFixture,
  entities: readonly EntityRow[],
  edges: readonly RelationshipTriple[],
): Promise<ShaclOutcome> {
  await fixture.ontology(CORPUS_ONTOLOGY);
  const entityIds = await fixture.entities(entities);
  await fixture.relationships(entityIds, edges);
  return await onCorpus(fixture);
}

/**
 * Assert the collapse both cases are about: two failed shapes, one finding, in the exact words.
 *
 * The engine answers one result per failed property shape and the rule states one fact about the
 * PAIR, so a consumer must receive one finding whatever the report counted.
 *
 * @param outcome - The engine's answer for one forbidden pair.
 * @param message - The sentence the rule states for that pair.
 */
function expectCollapsed(outcome: ShaclOutcome, message: string): void {
  expect(outcome.report.results.length).toBe(2);
  expect(outcome.findings.length).toBe(1);
  expect(outcome.findings[0]?.message).toBe(message);
}

describe("S3 — a finding names the engine that produced it and what it assumed", () => {
  it("labels every finding `deterministic` and `closed-world`, keeping the rule, class and severity", async () => {
    await withKgAxisFixture("rdf-validate-labels", async (fixture) => {
      await seedCorpus(fixture);
      const { findings } = await onCorpus(fixture);

      expect(findings.length).toBe(3);
      for (const label of findings.map(labelOf)) expect(label).toEqual(EXPECTED_LABEL);
    });
  });
});

describe("S2 — the engine states A9's sentence verbatim", () => {
  it("emits one finding per forbidden (type, from type, to type), in A9's exact words", async () => {
    await withKgAxisFixture("rdf-validate-sentences", async (fixture) => {
      await seedCorpus(fixture);
      const { findings, conforms } = await onCorpus(fixture);

      expect(findings.map((finding) => finding.message)).toEqual([
        APPROVES_VIOLATION,
        REQUIRES_RANGE_VIOLATION,
        REQUIRES_DOMAIN_VIOLATION,
      ]);
      expect(findings.map((finding) => finding.subject)).toEqual([
        "APPROVES",
        "REQUIRES",
        "REQUIRES",
      ]);
      expect(conforms).toBe(false);
    });
  });
});

describe("S2 — a row failing both sides is still one forbidden pair", () => {
  it("collapses a row that violates BOTH sides into one finding", async () => {
    await withKgAxisFixture("rdf-validate-both-sides", async (fixture) => {
      const outcome = await judgePair(
        fixture,
        [
          { name: "Ada", type: "PERSON" },
          { name: "Claim one", type: "CLAIM" },
        ],
        [["REQUIRES", 0, 1]],
      );

      // One row, failing the domain on `ex:from` and the range on `ex:to`.
      expectCollapsed(
        outcome,
        'relationship type "REQUIRES" connects PERSON to CLAIM, which the ontology does not ' +
          'permit: "REQUIRES" allows domains [COMPANY] and ranges [SYSTEM]',
      );
    });
  });
});

describe("S2 — two rows on one forbidden pair are one statement, not two", () => {
  it("collapses two rows joining the same forbidden pair into one finding", async () => {
    await withKgAxisFixture("rdf-validate-same-pair", async (fixture) => {
      const outcome = await judgePair(
        fixture,
        [
          { name: "Ada", type: "PERSON" },
          { name: "Ledger", type: "SYSTEM" },
          { name: "Ada again", type: "PERSON" },
          { name: "Ledger again", type: "SYSTEM" },
        ],
        [
          ["REQUIRES", 0, 1],
          ["REQUIRES", 2, 3],
        ],
      );

      // Two ROWS joining one pair: the pair, not the row, is what the rule forbids.
      expectCollapsed(outcome, REQUIRES_DOMAIN_VIOLATION);
    });
  });
});

describe("S4 — the engine judges only what the declaration constrains", () => {
  it("reports nothing for a permitted pair, a subtype-permitted pair, or an undeclared type", async () => {
    await withKgAxisFixture("rdf-validate-permitted", async (fixture) => {
      await fixture.ontology(CORPUS_ONTOLOGY);
      const entityIds = await fixture.entities([
        { name: "Acme", type: "COMPANY" },
        { name: "Rocket", type: "STARTUP" },
        { name: "Ada", type: "PERSON" },
        { name: "Mystery", type: "GHOST" },
        { name: "Claim one", type: "CLAIM" },
      ]);
      await fixture.relationships(entityIds, [
        ["EMPLOYS", 0, 2],
        ["EMPLOYS", 1, 2],
        ["TOUCHES", 3, 4],
        ["MENTIONS", 3, 4],
      ]);
      const { findings, conforms } = await onCorpus(fixture);

      expect(findings).toEqual([]);
      expect(conforms).toBe(true);
    });
  });

  it("leaves a declaration that constrains nothing unshaped, and finds nothing in it", async () => {
    const outcome = await validateWithShapes({
      quads: stackQuads([
        [FREE_FORM_RELATIONSHIP_TYPE, FREE_FORM_TYPE, "CLAIM"],
        ["MENTIONS", FREE_FORM_TYPE, "CLAIM"],
      ]),
      ontology: validateOntology({ entityTypes: ["CLAIM"], relationshipTypes: ["MENTIONS"] }),
    });

    // Declaring a TYPE is not declaring a constraint: with no domain and no range anywhere, no
    // shape is generated for any type, so a free-form row is neither shaped nor judged. It keeps
    // its general validation instead of being forced into an ontology it never adopted (S4).
    expect(outcome.shapes).toEqual([]);
    expect(outcome.report.results).toEqual([]);
    expect(outcome.findings).toEqual([]);
    expect(outcome.conforms).toBe(true);
  });
});

describe("S4 — a Stack with a NULL ontology column reaches no shape at all", () => {
  it("returns no shapes, no results and no findings for a Stack that declared nothing", async () => {
    await withKgAxisFixture("rdf-validate-undeclared", async (fixture) => {
      const entityIds = await fixture.entities([
        { name: "Ada", type: "PERSON" },
        { name: "Ledger", type: "SYSTEM" },
      ]);
      await fixture.relationships(entityIds, [["REQUIRES", 0, 1]]);
      const outcome = await onCorpus(fixture);

      // Same answer A9 gives today: a Stack that declared nothing has nothing to violate, so the
      // shapes graph is empty rather than permissive-and-present.
      expect(outcome.shapes).toEqual([]);
      expect(outcome.report.results).toEqual([]);
      expect(outcome.conforms).toBe(true);
      expect(outcome.findings).toEqual([]);
    });
  });
});

describe("L2 — supersession is not deletion", () => {
  it("still judges a row that carries the designation, and the row is the one the corpus named", async () => {
    await withKgAxisFixture("rdf-validate-retired", async (fixture) => {
      const seeded = await seedCorpus(fixture);
      const { findings } = await onCorpus(fixture);
      const retired = await fixture.client<{ id: string }[]>`
        select id from ontology_relationships
        where stack_id = ${fixture.stackId} and superseded_at is not null`;

      // Exactly ONE row is no longer current, and it is the row the corpus designated. The stamp is
      // this suite's write, so a case that stopped issuing it fails HERE instead of quietly
      // proving nothing: a row with a NULL stamp is a CURRENT row, and reading current rows is not
      // what L2 is about.
      expect(retired.map((row) => row.id)).toEqual([seeded.retiredRelationshipId]);
      // And that same stale row still reaches the shapes engine, so it was read and not skipped.
      expect(findings.map((finding) => finding.subject)).toContain("APPROVES");
    });
  });
});

describe("S3 — the raw SHACL report stays the carrier", () => {
  it("exposes `sh:ValidationReport` results and derives findings beside it, not inside it", async () => {
    await withKgAxisFixture("rdf-validate-report", async (fixture) => {
      const { fixture: seeded } = await seedCorpus(fixture);
      const { report } = await onCorpus(seeded);

      // The carrier is the engine's own report: one `sh:ValidationResult` per failed property
      // shape, three here because each of the corpus' three forbidden pairs misses exactly ONE
      // side — the domain of two, the range of the other. The findings below are the same three by
      // a different grouping: a report counts failed constraints, the rule counts forbidden triples.
      expect(report.conforms).toBe(false);
      expect(report.results.length).toBe(3);
      for (const result of report.results) {
        expect(result.severity?.value).toBe("http://www.w3.org/ns/shacl#Violation");
        expect(result.sourceConstraintComponent?.value).toBeTruthy();
      }
      expect(report.dataset.size).toBeGreaterThan(0);
    });
  });
});

describe("S3 — a class violation is closed-world presence, and claims no entailment", () => {
  it("reports the wrong endpoint class as a failed node shape, labelled closed-world", async () => {
    await withKgAxisFixture("rdf-validate-assumption", async (fixture) => {
      await fixture.ontology(CORPUS_ONTOLOGY);
      const entityIds = await fixture.entities([
        { name: "Acme", type: "COMPANY" },
        { name: "Ledger", type: "SYSTEM" },
      ]);
      // `EMPLOYS` declares range `PERSON`; a `SYSTEM` endpoint is a missing required value, which is
      // the missing-owner shape S3 is about — here expressed as `sh:class`, because a projected
      // relationship always STATES both of its endpoints: what this shape set can find absent is a
      // declared class, never an endpoint nobody wrote.
      await fixture.relationships(entityIds, [["EMPLOYS", 0, 1]]);
      const { findings, report } = await onCorpus(fixture);

      // MEASURED: the class requirement lives INSIDE the referenced node shape (`sh:node` pointing
      // at an `sh:or` of `sh:class` branches), so the component the engine reports at the top level
      // is the `sh:node` that failed — the class branch itself is the detail. Either way the claim
      // is "this endpoint is not of a declared class", which is presence in THIS graph.
      expect(report.results.map((result) => result.sourceConstraintComponent?.value)).toEqual([
        "http://www.w3.org/ns/shacl#NodeConstraintComponent",
      ]);
      // The pair a reader needs: which engine answered, and what it assumed. An entailment would
      // answer `deterministic` too, but with `open-world` — it would have to admit the endpoint may
      // be something this graph cannot see, and could therefore never report a missing value at all.
      expect(findings.map((finding) => [finding.engine, finding.assumption])).toEqual([
        ["deterministic", "closed-world"],
      ]);
      // Nothing in the served findings claims an inference, by label or by wording.
      expect(JSON.stringify(findings)).not.toMatch(/entail|inferr?|implied/iu);
    });
  });
});

describe("S1 — the adapter reads and does not write", () => {
  it("produces the same findings twice, and the lint's detector answers the same list", async () => {
    await withKgAxisFixture("rdf-validate-stable", async (fixture) => {
      await seedCorpus(fixture);
      const first = await onCorpus(fixture);
      const second = await onCorpus(fixture);
      const detected = await detectRelationshipConsistency(fixture.db, fixture.stackId);

      expect(shapesOf(second.findings)).toEqual(shapesOf(first.findings));
      // One engine, one answer: the detector is the lint's door to this adapter, so a detector that
      // returned its own verdict (or nothing) would fail here. Replaces the differential's role of
      // proving both sides agree — there is no second side left to disagree with.
      expect(shapesOf(detected)).toEqual(shapesOf(first.findings));
    });
  });

  it("validates a quad list and a parsed ontology without any database at all", async () => {
    const outcome = await validateWithShapes({
      quads: stackQuads([["REQUIRES", "PERSON", "SYSTEM"]]),
      ontology: validateOntology(CORPUS_ONTOLOGY),
    });

    expect(outcome.findings.length).toBe(1);
    expect(outcome.findings[0]?.message).toBe(REQUIRES_DOMAIN_VIOLATION);
    expect(outcome.shapes.length).toBeGreaterThan(0);
  });
});

describe("S1 — the tier `kg.relationship-domain-range` derives, by value", () => {
  it("answers MEDIUM through `threatOf`, named by the rule id it reports under", async () => {
    const { findings } = await validateWithShapes({
      quads: stackQuads([["REQUIRES", "PERSON", "SYSTEM"]]),
      ontology: validateOntology(CORPUS_ONTOLOGY),
    });

    // The rule declares `warning` and NO `threat`, so its class is DERIVED. The value is read
    // through `threatOf` — the one place that derivation is filled, and the call the ingest gate
    // itself makes (`routes/ingest/verdict-gate.ts:361`) — so a table where `warning` stopped saying
    // MEDIUM fails HERE, on the rule id it names, instead of in somebody's 409. No second copy of
    // the table lives in this assertion, which would let it disagree with the one that ships.
    expect(findings.map((finding) => [finding.rule, threatOf(finding)])).toEqual([
      [RULE, "MEDIUM"],
    ]);
  });
});

describe("S1 — the tier `kg.relationship-unattributed-result` derives, by value", () => {
  it("answers MEDIUM through `threatOf`, named by the rule id it reports under", async () => {
    const { namedNode, quad } = DataFactory;
    const edge = relationshipIri("r-unattributed");
    const typed = entityIri("e-typed");
    const untyped = entityIri("e-untyped");
    const { findings } = await validateWithShapes({
      // `ex:from` names an entity this projection states no type for, so the adapter cannot state
      // the pair A9 states and reports the node under its own rule. Same derivation, same door: a
      // second rule reaching MEDIUM through `severity` alone is what this case holds.
      quads: [
        quad(typed, namedNode(RDF_TYPE_IRI), entityTypeIri("SYSTEM")),
        quad(edge, namedNode(RDF_TYPE_IRI), relationshipTypeIri("REQUIRES")),
        quad(edge, namedNode(EX_FROM), untyped),
        quad(edge, namedNode(EX_TO), typed),
      ],
      ontology: validateOntology(CORPUS_ONTOLOGY),
    });

    expect(findings.map((finding) => [finding.rule, threatOf(finding)])).toEqual([
      [UNATTRIBUTED_RULE, "MEDIUM"],
    ]);
  });
});
