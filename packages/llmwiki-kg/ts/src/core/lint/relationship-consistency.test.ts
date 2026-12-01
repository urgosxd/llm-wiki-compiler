/**
 * @file packages/llmwiki-kg/ts/src/core/lint/relationship-consistency.test.ts
 * @description S4, A9's detector: every relationship row whose `(from type, to type)` pair falls
 * outside the domain and range the Stack's ontology declares for that row's relationship type.
 *
 * ## Why every case asserts the WHOLE finding list
 *
 * The list is the lint's product, so silence is as much a result as a warning. A case that checked
 * only its own finding could not tell "the unconstrained type said nothing" from "the unconstrained
 * type said something the assertion never looked at". Each case therefore asserts the entire list,
 * and the silence cases assert exactly `[]`.
 *
 * ## Why silence has three separate cases
 *
 * "No finding" has three different causes and they must not collapse into one another: the Stack
 * declared no ontology at all, the ontology declares no relationship domain or range, or the type
 * this row holds is simply not one the ontology constrains. The first two are refusals on A9's axis
 * record (`relationship-consistency-axis.test.ts`); the third is the rule's own scope. Each case
 * leaves exactly one of those conditions in place.
 *
 * ## Why the subtype case is here
 *
 * The declaration's own meaning of "inside the domains" is closure over the declared hierarchy: a
 * type satisfies a requirement when it IS one of them or descends from one. The shapes state that
 * closure as `sh:class` over `rdfs:subClassOf` (`core/rdf/shapes.ts`), and the engine evaluates it
 * in the data graph (`core/rdf/validate.ts`), so a lint that read the classes as literals would
 * report a violation the ontology itself permits. The case pins the closure rather than leaving it
 * to a future reader.
 *
 * ## Why this file is the migration's surviving contract
 *
 * The rule now runs on the shapes engine, so every case below is judged by the implementation that
 * replaced the TypeScript comparison — and the sentence, the grouping and the silences are asserted
 * exactly as they were before the flip. The differential that compared the two implementations over
 * one corpus is deleted with the comparison it validated; what survives is this contract plus the
 * engine's own pins in `core/rdf/validate.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { idOf, kgAxisStack, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgFinding } from "./findings.js";
import { detectRelationshipConsistency } from "./relationship-consistency.js";

/** The Stack's shape; an absent `ontology` leaves the column NULL and `relationships` a triple. */
interface Spec {
  readonly ontology?: unknown;
  readonly entityTypes: readonly string[];
  /** `[relationship type, from entity index, to entity index]`, indexed into `entityTypes`. */
  readonly relationships: readonly (readonly [string, number, number])[];
}

/** One constraint, written the way `stacks.ontology` stores it: domains and ranges per type. */
const EMPLOYS_ONTOLOGY = {
  entityTypes: ["COMPANY", "ORGANIZATION", "PERSON"],
  relationshipTypes: ["EMPLOYS"],
  relationships: [{ type: "EMPLOYS", domains: ["COMPANY", "ORGANIZATION"], ranges: ["PERSON"] }],
};

/** The one finding S4 states, verbatim, for `EMPLOYS` joining a `PERSON` to a `COMPANY`. */
const EMPLOYS_VIOLATION: KgFinding = {
  rule: "kg.relationship-domain-range",
  tier: "deterministic",
  threat: "MEDIUM",
  severity: "warning",
  class: "relationship",
  subject: "EMPLOYS",
  message:
    'relationship type "EMPLOYS" connects PERSON to COMPANY, which the ontology does not permit: ' +
    '"EMPLOYS" allows domains [COMPANY, ORGANIZATION] and ranges [PERSON]',
  // THE FLIP, in the commit that deleted the TypeScript comparison: the finding is now the shapes
  // engine's expression of the deterministic engine, and `closed-world` is what a shape assumes —
  // it reports what the graph does not hold.
  engine: "deterministic",
  assumption: "closed-world",
};

/** Build the Stack a case describes and run the detector over it. */
async function lint(slug: string, spec: Spec): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture(slug, async ({ db, stackId, build }) => {
    await build({
      ontology: spec.ontology,
      entityTypes: spec.entityTypes,
      relationships: spec.relationships,
    });
    return await detectRelationshipConsistency(db, stackId);
  });
}

describe("A9 — a pair outside the declared domain and range", () => {
  it("reports ONE warning naming the type, the pair it joins, and the declaration it judged", async () => {
    const findings = await lint("a9-violation", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(findings).toEqual([EMPLOYS_VIOLATION]);
  });

  it("states one finding per distinct pair, ordered by subject and then by message", async () => {
    const findings = await lint("a9-order", {
      ontology: EMPLOYS_ONTOLOGY,
      // Two entities of each endpoint type, so BOTH person-to-company rows are the same PAIR of
      // types: the lint states that fact once, however many rows realise it.
      entityTypes: ["PERSON", "PERSON", "COMPANY", "ORGANIZATION"],
      relationships: [
        ["EMPLOYS", 0, 2],
        ["EMPLOYS", 1, 2],
        ["EMPLOYS", 2, 3],
      ],
    });

    expect(findings.map((finding) => finding.message)).toEqual([
      'relationship type "EMPLOYS" connects COMPANY to ORGANIZATION, which the ontology does not ' +
        'permit: "EMPLOYS" allows domains [COMPANY, ORGANIZATION] and ranges [PERSON]',
      EMPLOYS_VIOLATION.message,
    ]);
  });
});

describe("A9 — silence is not a violation", () => {
  it("says nothing about a relationship type the ontology does not constrain", async () => {
    const findings = await lint("a9-unconstrained", {
      ontology: {
        ...EMPLOYS_ONTOLOGY,
        entityTypes: [...EMPLOYS_ONTOLOGY.entityTypes, "VALIDATOR"],
        relationshipTypes: ["EMPLOYS", "SUPPLIES"],
      },
      entityTypes: ["VALIDATOR", "COMPANY"],
      relationships: [["SUPPLIES", 0, 1]],
    });

    expect(findings).toEqual([]);
  });

  it("says nothing when the pair falls inside the declared domain and range", async () => {
    const findings = await lint("a9-permitted", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["COMPANY", "PERSON"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(findings).toEqual([]);
  });

  it("says nothing when a subtype satisfies the declared domain", async () => {
    const findings = await lint("a9-subtype", {
      ontology: {
        entityTypes: ["COMPANY", "PERSON", "STARTUP"],
        relationshipTypes: ["EMPLOYS"],
        subtypes: [{ child: "STARTUP", parent: "COMPANY" }],
        relationships: [{ type: "EMPLOYS", domains: ["COMPANY"], ranges: ["PERSON"] }],
      },
      entityTypes: ["STARTUP", "PERSON"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(findings).toEqual([]);
  });
});

describe("A9 — a Stack with nothing to compare", () => {
  it("emits NO finding when the Stack declared no ontology", async () => {
    const findings = await lint("a9-no-ontology", {
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(findings).toEqual([]);
  });

  it("emits NO finding when the ontology declares no relationship domain or range", async () => {
    const findings = await lint("a9-no-constraint", {
      ontology: { entityTypes: ["PERSON", "COMPANY"], relationshipTypes: ["EMPLOYS"] },
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(findings).toEqual([]);
  });
});

describe("S3 — A9 names the engine that produced it and the assumption it rests on", () => {
  it("says deterministic and closed-world, and names no engine this unit does not run", async () => {
    const findings = await lint("a9-engine", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    expect(findings.map((finding) => [finding.engine, finding.assumption])).toEqual([
      ["deterministic", "closed-world"],
    ]);
    // S5: no entailment and no model judgement in this unit, so no finding may claim one. Asserted
    // over the whole list rather than over the one finding, so an added engine label cannot hide
    // here; `semantic` is the label any such claim would have to carry.
    expect(findings.map((finding) => finding.engine)).not.toContain("semantic");
  });
});

describe("S1 — a result this projection cannot attribute is reported, never counted away", () => {
  it("names the relationship whose endpoint is absent from the projection, and states why", async () => {
    const { findings, relationshipId } = await withKgAxisFixture(
      "a9-unattributable",
      async (fixture) => {
        // One Stack's relationship pointing at ANOTHER Stack's entity: the row exists, the foreign
        // entity's own row exists, and the projection reads only this Stack's entities — so the
        // endpoint the shape judges has no declared type here. That is the case the engine reports
        // and the adapter cannot resolve to a pair, and it must not disappear into a counter.
        const elsewhere = await kgAxisStack(fixture.client, "a9-unattributable-elsewhere");
        const foreign = await elsewhere.namedEntities([{ name: "Acme", type: "COMPANY" }]);
        const local = await fixture.namedEntities([{ name: "Ada", type: "PERSON" }]);
        await fixture.ontology(EMPLOYS_ONTOLOGY);
        const [id] = await fixture.relationships(
          [idOf(foreign, "Acme"), idOf(local, "Ada")],
          [["EMPLOYS", 0, 1]],
        );
        if (id === undefined) throw new Error("the fixture stored no relationship row");
        return {
          findings: await detectRelationshipConsistency(fixture.db, fixture.stackId),
          relationshipId: id,
        };
      },
    );

    const subject = `https://llmwiki.dev/kg/relationship/${relationshipId}`;
    // ONE finding, though the engine answers a result per failed property shape: the subject is the
    // focus node, so two results on one relationship are one statement about it — never two.
    expect(findings).toEqual([
      {
        rule: "kg.relationship-unattributed-result",
        tier: "deterministic",
        threat: "LOW",
        severity: "warning",
        class: "relationship",
        subject,
        message:
          `the shapes engine reported a violation on "${subject}" that this projection cannot ` +
          "attribute to a forbidden pair: the relationship or one of its endpoints states no entity " +
          "type in this Stack's projection",
        engine: "deterministic",
        assumption: "closed-world",
      },
    ]);
  });
});
