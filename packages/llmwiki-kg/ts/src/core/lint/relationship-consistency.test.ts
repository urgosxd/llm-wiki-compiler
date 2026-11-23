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
 * The declaration's own meaning of "inside the domains" is `isEntityTypeAllowed`: a type satisfies
 * a requirement when it IS one of them or descends from one, and that is the predicate the
 * write-time guard uses. A lint that compared the raw strings instead would report a violation the
 * ontology itself permits, so the case pins the reuse rather than leaving it to a future reader.
 */
import { describe, expect, it } from "vitest";

import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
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
  severity: "warning",
  tier: "deterministic",
  class: "relationship",
  subject: "EMPLOYS",
  message:
    'relationship type "EMPLOYS" connects PERSON to COMPANY, which the ontology does not permit: ' +
    '"EMPLOYS" allows domains [COMPANY, ORGANIZATION] and ranges [PERSON]',
  engine: "typescript",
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
  it("says typescript and closed-world until the shapes replace this rule", async () => {
    const findings = await lint("a9-engine", {
      ontology: EMPLOYS_ONTOLOGY,
      entityTypes: ["PERSON", "COMPANY"],
      relationships: [["EMPLOYS", 0, 1]],
    });

    // HONESTLY TYPESCRIPT IN THIS UNIT. The rule runs in TypeScript today; the shape engine lands
    // later, and that task flips this literal in the same commit that deletes this implementation.
    // Claiming `shacl` before the migration exists would be the same defect as claiming nothing.
    expect(findings.map((finding) => [finding.engine, finding.assumption])).toEqual([
      ["typescript", "closed-world"],
    ]);
  });
});
