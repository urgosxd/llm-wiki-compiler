/**
 * @file packages/llmwiki-kg/ts/src/core/lint/rule-tier-census.test.ts
 * @description S3 and S6: the rule→severity/tier/threat census of every KG rule, READ from the
 * constants each rule's own module exports rather than restated here, so no existing rule's row can
 * move without a failing test.
 *
 * ## Why the census reads constants instead of retyping them
 *
 * A table of literals is not evidence. `kg.missing-relation: { threat: "LOW" }` describes the code
 * as it stood on the day somebody wrote the sentence: change the rule's severity tomorrow and the
 * sentence is still there, still passing, and the census has measured nothing. So every shipped rule
 * exports its `…_SEVERITY`, `…_TIER` and `…_THREAT`, its finding builder CONSUMES those symbols, and
 * this file reads the same symbols. What a rule declares and what a rule emits become one
 * expression, so the drift a census exists to catch is a compile error rather than a stale table.
 *
 * ## Why the threat is the axis worth pinning
 *
 * The axis has NO default any more (`odd/tasks/untiered-findings.md` S1, S4): `threatOf` answers the
 * DECLARED tier and `undefined` when a rule declared none, because the `severity -> threat` table it
 * used to consult mapped `info`, `warning` and `error` to one answer and published it as though a
 * rule had chosen it. So `MEDIUM` and `HIGH` are reachable only by a producer that WRITES one, and a
 * row with no threat is a rule that asks nobody — which is the honest state of a finding decided
 * from stored rows. The census used to read seven such rows as `LOW`; that is the change a census
 * exists for, because it rewrote the class of most rows at once and no single-rule case would notice.
 * Each row therefore states the EFFECTIVE threat — the written one, and `undefined` when the rule
 * writes none — so a rule that stops writing a threat, or starts, moves a count here.
 *
 * ## Why it is observed as well as declared
 *
 * A constant can still drift from an emitted finding if a builder stops consuming it, so each of the
 * eleven rows is ALSO compared against a real finding: the pure builders A9, the shapes adapter and
 * the two cardinality rules publish, A6's builder over a pair that needs no store to name, the four
 * rules a stored fixture provokes, the entity state the orphan detector's second rule reports over a
 * refused edge, and the contradiction rule's own finding. Eleven of the twelve rows are declared by
 * their own constants; the twelfth is the contradiction rule, whose severity and threat are DERIVED
 * from the model's band and confidence rather than written down, so its row is read from the finding
 * its own builder composes — `findingOf`, the same function production calls for every pair the gate
 * keeps — and asserted here beside the eleven.
 */
import { threatOf } from "@repo/foundation";
import type { Threat } from "@repo/foundation";
import { describe, expect, it } from "vitest";

import {
  changeFor,
  contradictionAssessment,
  fanOutEdges,
} from "../contradiction/contradiction-test-fixtures.js";
import { selectCandidatePairs } from "../contradiction/candidates.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_SEVERITY,
  KG_RELATIONSHIP_DOMAIN_RANGE_THREAT,
  KG_RELATIONSHIP_DOMAIN_RANGE_TIER,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_SEVERITY,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_TIER,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_SEVERITY,
  KG_RELATIONSHIP_REQUIRED_MISSING_THREAT,
  KG_RELATIONSHIP_REQUIRED_MISSING_TIER,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_SEVERITY,
  KG_RELATIONSHIP_UNATTRIBUTED_THREAT,
  KG_RELATIONSHIP_UNATTRIBUTED_TIER,
  relationshipDomainRangeFinding,
  maxCountExceededFinding,
  requiredRelationshipMissingFinding,
  unattributedResultFinding,
} from "../rdf/rules.js";
import { SERVICE_ROWS, serviceCycle, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgFinding, KgSeverity, KgTier } from "./findings.js";
import {
  cycleFinding,
  KG_RELATIONSHIP_CYCLE_SEVERITY,
  KG_RELATIONSHIP_CYCLE_THREAT,
  KG_RELATIONSHIP_CYCLE_TIER,
} from "./graph-cycles.js";
import { lintKgStack } from "./lint-stack.js";
import {
  KG_MISSING_RELATION_RULE,
  KG_MISSING_RELATION_SEVERITY,
  KG_MISSING_RELATION_THREAT,
  KG_MISSING_RELATION_TIER,
  missingRelationFinding,
} from "./missing-relation.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_REJECTED_ONLY_SEVERITY,
  KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT,
  KG_ORPHAN_ENTITY_REJECTED_ONLY_TIER,
  KG_ORPHAN_ENTITY_RULE,
  KG_ORPHAN_ENTITY_SEVERITY,
  KG_ORPHAN_ENTITY_THREAT,
  KG_ORPHAN_ENTITY_TIER,
} from "./orphan-entity.js";
import { KG_PROSE_CONTRADICTION_RULE } from "./prose-contradiction-rule.js";
import { RULE_THREATS, SEMANTIC_RULE_IDS } from "./rule-catalog.js";
import { findingOf, KG_SEMANTIC_CONTRADICTION_RULE } from "./semantic-contradiction.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_ONTOLOGY_ACYCLICITY_SEVERITY,
  KG_ONTOLOGY_ACYCLICITY_THREAT,
  KG_ONTOLOGY_ACYCLICITY_TIER,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNDECLARED_SEVERITY,
  KG_TYPE_UNDECLARED_THREAT,
  KG_TYPE_UNDECLARED_TIER,
  KG_TYPE_UNUSED_RULE,
  KG_TYPE_UNUSED_SEVERITY,
  KG_TYPE_UNUSED_THREAT,
  KG_TYPE_UNUSED_TIER,
} from "./type-consistency.js";

/** One row of the census: how loud the rule speaks, where it came from, and what it threatens. */
interface CensusEntry {
  readonly severity: KgSeverity;
  readonly tier: KgTier;
  /** The tier the rule DECLARES, or `undefined` when it declares none — never a filled-in default. */
  readonly threat: Threat | undefined;
}

/** The relationship type the fixture declares acyclic; every edge of its cycle carries it. */
const TYPE = "DEPENDS_ON";

/** The declaration the store-backed case writes: two entity types, one acyclic relationship type. */
const DECLARATION = {
  entityTypes: ["SERVICE", "LEDGER"],
  relationshipTypes: [TYPE],
  acyclicRelationshipTypes: [TYPE],
};

/** The twelve rules the census covers, each id named by the constant its own module exports. */
const ALL_RULES: readonly string[] = [
  KG_MISSING_RELATION_RULE,
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_ORPHAN_ENTITY_RULE,
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
];

/**
 * The row a rule's own constants declare, with the threat read through `threatOf`.
 *
 * An `undefined` threat is the rule's DECLARATION that it writes none, and nothing fills it in: the
 * row states `undefined` too, because that IS the effective tier of a finding that assigns none.
 * Passing `undefined` through a spread instead would put an own `threat: undefined` key on the
 * finding, which is a different object from one that omits the field.
 *
 * @param severity - The `…_SEVERITY` constant the rule exports.
 * @param tier - The `…_TIER` constant the rule exports.
 * @param threat - The `…_THREAT` constant the rule exports, `undefined` when it writes none.
 * @returns The rule's census row.
 */
function declared(severity: KgSeverity, tier: KgTier, threat: Threat | undefined): CensusEntry {
  return {
    severity,
    tier,
    // Through the seam, with the severity alone when the rule writes none: `threatOf` is the ONE
    // door to the axis, and it now answers exactly what was declared — nothing, in that case.
    threat: threatOf(threat === undefined ? { severity } : { severity, threat }),
  };
}

/**
 * Eleven rules, each row read from that rule's own module, plus the contradiction rule read below. *
 * Nothing here is typed twice: the key is the rule-id constant and the values are the severity,
 * tier and threat constants the finding builder spreads, so a rule whose builder changed one of
 * them would report a different row than this table states.
 */
const CENSUS: Readonly<Record<string, CensusEntry>> = {
  [KG_MISSING_RELATION_RULE]: declared(
    KG_MISSING_RELATION_SEVERITY,
    KG_MISSING_RELATION_TIER,
    KG_MISSING_RELATION_THREAT,
  ),
  [KG_ONTOLOGY_ACYCLICITY_RULE]: declared(
    KG_ONTOLOGY_ACYCLICITY_SEVERITY,
    KG_ONTOLOGY_ACYCLICITY_TIER,
    KG_ONTOLOGY_ACYCLICITY_THREAT,
  ),
  [KG_ORPHAN_ENTITY_RULE]: declared(
    KG_ORPHAN_ENTITY_SEVERITY,
    KG_ORPHAN_ENTITY_TIER,
    KG_ORPHAN_ENTITY_THREAT,
  ),
  [KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE]: declared(
    KG_ORPHAN_ENTITY_REJECTED_ONLY_SEVERITY,
    KG_ORPHAN_ENTITY_REJECTED_ONLY_TIER,
    KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT,
  ),
  [KG_RELATIONSHIP_CYCLE_RULE]: declared(
    KG_RELATIONSHIP_CYCLE_SEVERITY,
    KG_RELATIONSHIP_CYCLE_TIER,
    KG_RELATIONSHIP_CYCLE_THREAT,
  ),
  [KG_RELATIONSHIP_DOMAIN_RANGE_RULE]: declared(
    KG_RELATIONSHIP_DOMAIN_RANGE_SEVERITY,
    KG_RELATIONSHIP_DOMAIN_RANGE_TIER,
    KG_RELATIONSHIP_DOMAIN_RANGE_THREAT,
  ),
  [KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE]: declared(
    KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_SEVERITY,
    KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_TIER,
    KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT,
  ),
  [KG_RELATIONSHIP_REQUIRED_MISSING_RULE]: declared(
    KG_RELATIONSHIP_REQUIRED_MISSING_SEVERITY,
    KG_RELATIONSHIP_REQUIRED_MISSING_TIER,
    KG_RELATIONSHIP_REQUIRED_MISSING_THREAT,
  ),
  [KG_RELATIONSHIP_UNATTRIBUTED_RULE]: declared(
    KG_RELATIONSHIP_UNATTRIBUTED_SEVERITY,
    KG_RELATIONSHIP_UNATTRIBUTED_TIER,
    KG_RELATIONSHIP_UNATTRIBUTED_THREAT,
  ),
  [KG_TYPE_UNDECLARED_RULE]: declared(
    KG_TYPE_UNDECLARED_SEVERITY,
    KG_TYPE_UNDECLARED_TIER,
    KG_TYPE_UNDECLARED_THREAT,
  ),
  [KG_TYPE_UNUSED_RULE]: declared(
    KG_TYPE_UNUSED_SEVERITY,
    KG_TYPE_UNUSED_TIER,
    KG_TYPE_UNUSED_THREAT,
  ),
};

/**
 * The census's answer for one finding: its severity, its tier, and the threat `threatOf` reads.
 *
 * @param finding - Any KG finding.
 * @returns Its census row.
 */
function entryOf(finding: KgFinding): CensusEntry {
  return { severity: finding.severity, tier: finding.tier, threat: threatOf(finding) };
}

/**
 * The finding the contradiction rule emits for one judged colliding pair.
 *
 * The judgement is stated here instead of being asked of a scripted engine: the census measures what
 * the rule WRITES on a finding, and `findingOf` is where it writes it.
 *
 * @returns The one finding a severe judgement produces.
 */
function contradictionFinding(): KgFinding {
  const [candidate] = selectCandidatePairs(fanOutEdges(2), changeFor(["ent-ada"])).candidates;
  if (candidate === undefined) throw new Error("the colliding pair produced no candidate");
  return findingOf({ candidate, assessment: contradictionAssessment(0.9) });
}

/**
 * The whole table: the eleven declared rows, plus the row read from the contradiction rule.
 *
 * The added rule's row is read from the finding its builder composed rather than from a constant
 * because the rule derives its severity and threat from the judgement it was handed. It is not a
 * literal either: the row in this table is what the rule emitted, and the expectation about it is
 * asserted beside the ten.
 *
 * @returns The twelve rows, keyed by rule id.
 */
function censusRows(): Readonly<Record<string, CensusEntry>> {
  const added = contradictionFinding();
  return { ...CENSUS, [added.rule]: entryOf(added) };
}

/**
 * A6's finding over one pair, built from literals: observing this rule needs no store and starts
 * no detector, so the pair is named here rather than provoked out of a fixture.
 *
 * @returns The rule's finding for one co-observed, unlinked pair.
 */
function missingPairFinding(): KgFinding {
  const entity = { id: "ent-a", name: "Ada" };
  const other = { id: "ent-b", name: "Grace" };
  return missingRelationFinding(
    { documentId: "doc-1", chunkIndex: 0, entities: [entity, other] },
    { first: entity, second: other },
  );
}

/**
 * The cardinality rule's finding over one unmet minimum, built from literals: the requirement needs
 * no store to name, so it is stated here rather than provoked out of a fixture.
 *
 * @returns The rule's finding for one entity carrying none of what its declaration requires.
 */
function requiredPairFinding(): KgFinding {
  return requiredRelationshipMissingFinding({
    entityName: "service a",
    entityType: "SERVICE",
    requirement: { entityType: "SERVICE", relationshipType: TYPE, minCount: 1 },
    observed: 0,
  });
}

/**
 * The maximum-exceeded rule's finding over one entity that asserts too many, built from literals.
 *
 * The declared bound and the observed count are BOTH stated here, because they are the two numbers
 * the rule's sentence has to name: an excess read off a guess would pass a test that only checked
 * the rule id.
 *
 * @returns The rule's finding for one entity asserting two edges where one is the maximum.
 */
function exceededPairFinding(): KgFinding {
  return maxCountExceededFinding(
    {
      entityName: "service a",
      entityType: "SERVICE",
      requirement: { entityType: "SERVICE", relationshipType: TYPE, minCount: 1, maxCount: 1 },
      observed: 2,
    },
    1,
  );
}

/**
 * The findings the rejected-only rule emits for one Stack whose only edge is refused.
 *
 * The observed half of the eleventh row, and it needs a STORE: the state that rule names is "edges
 * exist and none was accepted", which no builder can be handed without rows.
 *
 * @returns The findings of that rule, over two entities one refused edge names on both sides.
 */
async function rejectedOnlyFindings(): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture("rule-tier-census-rejected-only", async (fixture) => {
    const ids = await fixture.entities([{ name: "service a" }, { name: "service b" }]);
    await fixture.relationships([ids[0] ?? "", ids[1] ?? ""], [[TYPE, 0, 1, "rejected"]]);
    const findings = (await lintKgStack(fixture.db, fixture.stackId)).findings;
    return findings.filter((finding) => finding.rule === KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE);
  });
}

/**
 * Lint one Stack holding an orphan, an undeclared type, an unused declared type and a cycle.
 *
 * @returns Every finding the composed lint reported over those rows.
 */
async function lintCensusStack(): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture("rule-tier-census", async (fixture) => {
    await fixture.ontology(DECLARATION);
    const ids = await fixture.entities([...SERVICE_ROWS, { name: "ledger", type: "UNKNOWN" }]);
    await fixture.relationships([ids[0] ?? "", ids[1] ?? "", ids[2] ?? ""], serviceCycle(TYPE));
    return (await lintKgStack(fixture.db, fixture.stackId)).findings;
  });
}

/**
 * The rules that declare no threat, and the answer is now EMPTY.
 *
 * Every finding this lint can fire is produced either by a deterministic rule, whose tier is a
 * property of the rule and is therefore declared in `rule-catalog.ts`, or by the semantic engine,
 * which states one per finding. So there is no rule left that asks nobody, and this list is the
 * statement of that: an id that APPEARED here again would be a rule whose findings are published
 * untiered, which is the defect (`untieredCount === findingCount` on 100% of production findings)
 * this list was rewritten to close.
 *
 * Spelled as a list rather than derived from the table, for the reason the census exists: a rule
 * that stops declaring a tier has to be moved HERE, in the same commit.
 */
const UNTIERED_RULES: readonly string[] = [];

/**
 * The rules of a measured table whose row declares no tier, sorted so the answer is a set.
 *
 * @param rows - The census rows, keyed by rule id.
 * @returns The rule ids whose effective threat is `undefined`.
 */
function untieredRules(rows: Readonly<Record<string, CensusEntry>>): readonly string[] {
  return Object.entries(rows)
    .filter(([, row]) => row.threat === undefined)
    .map(([rule]) => rule)
    .sort();
}

describe("the KG rule census — twelve rules, each row read from the code that emits it", () => {
  it("covers exactly the twelve rules, and pins every column of the table", async () => {
    const rows = censusRows();
    expect(Object.keys(rows).sort()).toEqual([...ALL_RULES].sort());
    // The table stated as counts, one column at a time: a SEVERITY, TIER or THREAT that moved in ANY
    // rule moves one of these counts. That is what a row-by-row case cannot give the two rules no
    // fixture provokes and no builder can be handed a pair for, and it is what `A6` in particular
    // needs: a tier change there is invisible everywhere else. The three vocabularies are disjoint,
    // so one count reads all three without a key to say which column it meant.
    const count = (value: string): number =>
      Object.values(rows).filter(
        (row) => row.severity === value || row.tier === value || row.threat === value,
      ).length;
    // The merged truth of the census, one column at a time, now that every deterministic rule
    // DECLARES its tier (`rule-catalog.ts`). A threat count is still a count of declarations, and
    // after this change it is a count over the whole table: HIGH holds the THREE producers whose
    // remedy needs a human ruling before a run may proceed (an unmet declared requirement, an
    // exceeded declared maximum, and the semantic contradiction), MEDIUM holds the five that report
    // a graph denying its own model or a structural check that cannot run (a cycle in an acyclic
    // type, an undeclared type, an out-of-domain edge, an entity whose only edges were refused, and
    // the missing acyclicity declaration), and LOW holds the four that assert nothing false — the
    // two observations of absence, the declaration ahead of the corpus, and the projection's own
    // coverage diagnostic.
    // Every row was moved by the constant its rule exports, and read back from the table. The
    // population moved DELIBERATELY by exactly one finding in each of the three counters below
    // (HIGH 2 -> 3, error 2 -> 3, deterministic 10 -> 11), and no other counter moved: one new
    // deterministic HIGH is the whole of the change.
    expect([count("HIGH"), count("MEDIUM"), count("LOW")]).toEqual([3, 5, 4]);
    expect(untieredRules(rows)).toEqual(UNTIERED_RULES);
    // The sixth `warning` is `kg.orphan-entity-rejected-only`: an orphan is an observation and
    // stays `info`, while an entity whose every edge the ontology refused is a connection the
    // graph claims and its own declaration denies.
    expect([count("error"), count("warning"), count("info")]).toEqual([3, 5, 4]);
    expect([count("deterministic"), count("provider-judgement"), count("derived-view")]).toEqual([
      11, 1, 0,
    ]);
  });

  it("names every producer of the blocking class, and no other", async () => {
    const rows = censusRows();
    // S3: the blocking class is reachable only where a rule WROTE it, and THREE rules write it. This
    // is the assertion that must not pass by accident: it names the producers rather than counting
    // them, so a fourth HIGH producer reappearing fails here by NAME even when the counts above still
    // add up. `kg.ontology-acyclicity-undeclared` was a candidate for the class and was NOT promoted:
    // in this system `HIGH` refuses an ingest, and its remedy is not in the document being ingested
    // (see that constant's doc). `kg.relationship-cycle` was another producer until `main` demoted
    // it; both are named in the counts above as the negative cases they now are.
    expect(
      Object.entries(rows)
        .filter(([, row]) => row.threat === "HIGH")
        .map(([rule]) => rule)
        .sort(),
    ).toEqual([
      KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
      KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
      KG_SEMANTIC_CONTRADICTION_RULE,
    ]);
    expect(CENSUS[KG_RELATIONSHIP_CYCLE_RULE]?.threat).toBe("MEDIUM");
  });

  it("derives no tier from any severity, so a rule cannot reach the blocking class by accident", async () => {
    const rows = censusRows();
    for (const [rule, row] of Object.entries(rows)) {
      // No severity implies any tier at all any more, which is the strongest form of the fence the
      // old default was already too weak to be: a severity alone reaches neither `HIGH` nor `MEDIUM`,
      // and it does not reach `LOW` either, because nothing may be inferred from loudness.
      expect(threatOf({ severity: row.severity }), rule).toBeUndefined();
    }
    expect(threatOf({ severity: "info" })).toBeUndefined();
    expect(threatOf({ severity: "warning" })).toBeUndefined();
    expect(threatOf({ severity: "error" })).toBeUndefined();
  });
});

describe("the census as observed — every builder and a real lint agree with their own rows", () => {
  it("reports the six builders' rows unchanged, including the pair A6 states without a store", () => {
    expect(entryOf(requiredPairFinding())).toEqual(CENSUS[KG_RELATIONSHIP_REQUIRED_MISSING_RULE]);
    expect(entryOf(exceededPairFinding())).toEqual(CENSUS[KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE]);
    expect(entryOf(cycleFinding(TYPE, ["a", "b", "a"]))).toEqual(CENSUS[KG_RELATIONSHIP_CYCLE_RULE]);
    expect(
      entryOf(
        relationshipDomainRangeFinding(
          { type: TYPE, fromType: "SERVICE", toType: "SERVICE" },
          { type: TYPE, domains: ["SERVICE"], ranges: ["SERVICE"] },
        ),
      ),
    ).toEqual(CENSUS[KG_RELATIONSHIP_DOMAIN_RANGE_RULE]);
    expect(entryOf(unattributedResultFinding(undefined))).toEqual(
      CENSUS[KG_RELATIONSHIP_UNATTRIBUTED_RULE],
    );
    expect(entryOf(missingPairFinding())).toEqual(CENSUS[KG_MISSING_RELATION_RULE]);
  });

  it("reports the four rules a stored fixture provokes with their census rows", async () => {
    const findings = await lintCensusStack();
    const observed = new Map(findings.map((finding) => [finding.rule, entryOf(finding)]));

    expect([...observed.keys()].sort()).toEqual([
      KG_ORPHAN_ENTITY_RULE,
      KG_RELATIONSHIP_CYCLE_RULE,
      KG_TYPE_UNDECLARED_RULE,
      KG_TYPE_UNUSED_RULE,
    ]);
    for (const [rule, entry] of observed) expect(entry).toEqual(CENSUS[rule]);
  });

  it("reports the rule this unit adds with the row it writes for itself", async () => {
    // The one row whose module this change does not own, pinned here as well as in the rule's own
    // suite: `severity` is the wiki's vocabulary, the tier says a provider judged it, and the
    // blocking class is a WRITTEN threat rather than an inferred one (S3).
    expect(entryOf(contradictionFinding())).toEqual({
      severity: "error",
      tier: "provider-judgement",
      threat: "HIGH",
    });
  });
});

describe("the prose rule — provider-judgement with a written threat and no rule default", () => {
  it("is semantic, declares no default threat, and reads MEDIUM only from a written one", () => {
    expect(SEMANTIC_RULE_IDS).toContain(KG_PROSE_CONTRADICTION_RULE);
    expect(Object.keys(RULE_THREATS)).not.toContain(KG_PROSE_CONTRADICTION_RULE);
    const prose: KgFinding = {
      rule: KG_PROSE_CONTRADICTION_RULE,
      severity: "warning",
      tier: "provider-judgement",
      class: "prose",
      subject: "concept-page:7",
      message: "the claim contradicts the cited span",
      engine: "semantic",
      assumption: "open-world",
      threat: "MEDIUM",
    };
    expect(entryOf(prose)).toEqual({
      severity: "warning",
      tier: "provider-judgement",
      threat: "MEDIUM",
    });
  });
});

describe("the census as observed — the rejected-only state, read off a stored refused edge", () => {
  it("reports the rule with the row it declares, over both endpoints of one refused edge", async () => {
    const observed = await rejectedOnlyFindings();
    // One refused edge names both of its endpoints, so both entities are in the third state.
    expect(observed).toHaveLength(2);
    for (const finding of observed) expect(entryOf(finding)).toEqual(CENSUS[finding.rule]);
  });
});
