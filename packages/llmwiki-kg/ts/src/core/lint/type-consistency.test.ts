/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-consistency.test.ts
 * @description S3, A8's detector: the type values a Stack's rows actually hold, compared with
 * the type values its ontology declares, in both directions, plus S5a's single per-Stack
 * finding recording that the ontology declares no relationship type acyclic — emitted only while
 * the declaration names none (see the `S5a — the silence is reported only while…` cases).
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
import { describe, expect, it } from "vitest";

import { threatOf } from "@repo/foundation";

import { typeRows, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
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
  tier: "deterministic",
  threat: "MEDIUM",
  severity: "info",
  class: "relationship",
  subject: "ontology:acyclicity",
  message: "no relationship type is declared acyclic, so cycle validation is unavailable",
  engine: "deterministic",
  assumption: "closed-world",
};

/** A8's undeclared entity type, verbatim: the one finding a declared-acyclicity Stack keeps. */
const ALIEN_UNDECLARED: KgFinding = {
  rule: "kg.type-undeclared",
  tier: "deterministic",
  threat: "MEDIUM",
  severity: "warning",
  class: "entity",
  subject: "ALIEN_CONSTRUCT",
  message: 'entity type "ALIEN_CONSTRUCT" is not declared in the index ontology',
  engine: "deterministic",
  assumption: "closed-world",
};

/** Build the Stack a case describes and run the detector over it. */
async function lint(slug: string, spec: Spec): Promise<Fixture> {
  return await withKgAxisFixture(slug, async ({ db, stackId, build }) => {
    await build(typeRows(spec));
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
        tier: "deterministic",
        threat: "MEDIUM",
        severity: "warning",
        class: "entity",
        subject: "ALIEN_CONSTRUCT",
        message: 'entity type "ALIEN_CONSTRUCT" is not declared in the index ontology',
        engine: "deterministic",
        assumption: "closed-world",
      },
      {
        rule: "kg.type-unused",
        tier: "deterministic",
        threat: "LOW",
        severity: "info",
        class: "entity",
        subject: "COMPANY",
        message: 'ontology declares entity type "COMPANY" but no entity in this index uses it',
        engine: "deterministic",
        assumption: "closed-world",
      },
    ]);

    // The tier, by value: this rule DECLARES `MEDIUM` (`rule-catalog.ts`) and nothing is derived
    // from the severity any more (`odd/tasks/untiered-findings.md` S4). `threatOf` is the call the
    // ingest gate makes, so what a consumer reads for this rule is asserted here beside the
    // severity assertion above rather than in place of it: a value the rule wrote, never a `LOW`
    // inferred from `warning`.
    expect(fixture.findings.filter((f) => f.rule === "kg.type-undeclared").map(threatOf)).toEqual([
      "MEDIUM",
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
        tier: "deterministic",
        threat: "MEDIUM",
        severity: "warning",
        class: "relationship",
        subject: "DRIVES",
        message: 'relationship type "DRIVES" is not declared in the index ontology',
        engine: "deterministic",
        assumption: "closed-world",
      },
      {
        rule: "kg.type-unused",
        tier: "deterministic",
        threat: "LOW",
        severity: "info",
        class: "relationship",
        subject: "SUPPLIES",
        message: 'ontology declares relationship type "SUPPLIES" but no relationship in this index uses it',
        engine: "deterministic",
        assumption: "closed-world",
      },
    ]);
  });
});

describe("A8 — a declared ENTITY type the rows never use", () => {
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
        tier: "deterministic",
        threat: "LOW",
        severity: "info",
        class: "entity",
        subject: "COMPANY",
        message: 'ontology declares entity type "COMPANY" but no entity in this index uses it',
        engine: "deterministic",
        assumption: "closed-world",
      },
    ]);
  });
});

describe("A8 — a declared RELATIONSHIP type the rows never use", () => {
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
        tier: "deterministic",
        threat: "LOW",
        severity: "info",
        class: "relationship",
        subject: "EMPLOYS",
        message: 'ontology declares relationship type "EMPLOYS" but no relationship in this index uses it',
        engine: "deterministic",
        assumption: "closed-world",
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

describe("S5a — the silence is reported only while the ontology declares nothing acyclic", () => {
  it("does not report it when the ontology declares an acyclic relationship type (S1)", async () => {
    const fixture = await lint("lint-acyclicity-declared", {
      ontology: {
        entityTypes: ["ORGANIZATION"],
        relationshipTypes: ["SUPPLIES"],
        acyclicRelationshipTypes: ["SUPPLIES"],
      },
      entityTypes: ["ORGANIZATION", "ALIEN_CONSTRUCT"],
      relationshipTypes: ["SUPPLIES"],
    });

    // The declaration is no longer silent, so the sentence `no relationship type is declared
    // acyclic` would be false in the same report where A10 measures the declaration. What must
    // survive is A8 itself, and only that: the list is the undeclared type's warning and nothing
    // else — no silence, and no positive finding minted to replace it.
    expect(fixture.findings).toEqual([ALIEN_UNDECLARED]);
  });

  it("still reports it when the ontology declares relationship types but none acyclic", async () => {
    const fixture = await lint("lint-acyclicity-key-absent", {
      ontology: { entityTypes: ["ORGANIZATION"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
    });

    // The refusal stays the default (S1), asserted exactly as before the axiom existed: same id,
    // same message, same severity, same subject, same engine pair.
    expect(fixture.findings).toEqual([ACYCLICITY]);
  });

  it("treats an empty acyclicRelationshipTypes list as nothing declared", async () => {
    const fixture = await lint("lint-acyclicity-key-empty", {
      ontology: {
        entityTypes: ["ORGANIZATION"],
        relationshipTypes: ["SUPPLIES"],
        acyclicRelationshipTypes: [],
      },
      entityTypes: ["ORGANIZATION", "ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
    });

    // The key being PRESENT is not a declaration: an empty list names no type, which is the same
    // state as the key being absent, and the finding cannot depend on how the JSON was spelled.
    expect(fixture.findings).toEqual([ACYCLICITY]);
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

describe("S3 — every A8 finding names the engine that produced it and the assumption it rests on", () => {
  it("says deterministic and closed-world on all three directions and on the acyclicity silence", async () => {
    const fixture = await lint("lint-engine-pair", {
      ontology: { entityTypes: ["ORGANIZATION", "COMPANY"], relationshipTypes: ["SUPPLIES"] },
      entityTypes: ["ORGANIZATION", "ALIEN_CONSTRUCT"],
      relationshipTypes: ["DRIVES"],
    });

    // One pair per finding, never one default for the whole list: the acyclicity silence and both
    // halves of A8 are listed, so a rule that stated the pair on one direction and stayed silent on
    // the other fails here. The pair itself is the deterministic closed-world one because a declared
    // constraint over stored rows decides the rule, and pinned so that a relabel is a visible diff.
    expect(
      fixture.findings.map((finding) => [finding.rule, finding.engine, finding.assumption]),
    ).toEqual([
      ["kg.ontology-acyclicity-undeclared", "deterministic", "closed-world"],
      ["kg.type-undeclared", "deterministic", "closed-world"],
      ["kg.type-undeclared", "deterministic", "closed-world"],
      ["kg.type-unused", "deterministic", "closed-world"],
      ["kg.type-unused", "deterministic", "closed-world"],
    ]);
  });
});
