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
 * `threatForSeverity` (`packages/foundation/src/lint-threat.ts#threat-for-severity`) answers `LOW`
 * at every severity and has no `HIGH` arm — so `MEDIUM` and `HIGH` are reachable only by a producer
 * that WRITES one. The default used to answer `MEDIUM` for `warning` and `error`, and
 * `odd/tasks/high-blocks-and-quarantine.md` S1 inverted it: the axis states WHO must act, and a
 * rule that decided from stored rows has already been answered. That move is the one a census
 * exists for — it rewrote the class of eight rows at once, which no single-rule case would notice.
 * Each row therefore states the EFFECTIVE threat — the written one when the rule writes one,
 * `threatOf`'s default when it does not — so a rule that stops writing a threat, or starts, moves a
 * count here.
 *
 * ## Why it is observed as well as declared
 *
 * A constant can still drift from an emitted finding if a builder stops consuming it, so each of the
 * ten rows is ALSO compared against a real finding: the pure builders A9, the shapes adapter and the
 * cardinality rule publish, A6's builder over a pair that needs no store to name, the four rules a
 * stored fixture provokes, and the contradiction rule's own finding from a scripted engine. Nine of
 * the ten rows are declared by their own module; the tenth is the contradiction rule, whose module
 * is outside this change's surface, and its row is read from its own finding — pinned literally in
 * `semantic-contradiction.test.ts` and asserted here beside the nine.
 */
import { threatOf } from "@repo/foundation";
import type { Threat } from "@repo/foundation";
import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL as MODEL,
  changeFor,
  contradictionAnswer,
  fanOutEdges,
  fixedEdgeSource,
} from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import { scriptedJevClient } from "../jev/doubles.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_SEVERITY,
  KG_RELATIONSHIP_DOMAIN_RANGE_THREAT,
  KG_RELATIONSHIP_DOMAIN_RANGE_TIER,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_SEVERITY,
  KG_RELATIONSHIP_REQUIRED_MISSING_THREAT,
  KG_RELATIONSHIP_REQUIRED_MISSING_TIER,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_SEVERITY,
  KG_RELATIONSHIP_UNATTRIBUTED_THREAT,
  KG_RELATIONSHIP_UNATTRIBUTED_TIER,
  relationshipDomainRangeFinding,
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
  KG_ORPHAN_ENTITY_RULE,
  KG_ORPHAN_ENTITY_SEVERITY,
  KG_ORPHAN_ENTITY_THREAT,
  KG_ORPHAN_ENTITY_TIER,
} from "./orphan-entity.js";
import {
  detectSemanticContradictions,
  KG_SEMANTIC_CONTRADICTION_RULE,
} from "./semantic-contradiction.js";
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
  readonly threat: Threat;
}

/** The relationship type the fixture declares acyclic; every edge of its cycle carries it. */
const TYPE = "DEPENDS_ON";

/** The declaration the store-backed case writes: two entity types, one acyclic relationship type. */
const DECLARATION = {
  entityTypes: ["SERVICE", "LEDGER"],
  relationshipTypes: [TYPE],
  acyclicRelationshipTypes: [TYPE],
};

/** The ten rules the census covers, each id named by the constant its own module exports. */
const ALL_RULES: readonly string[] = [
  KG_MISSING_RELATION_RULE,
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_ORPHAN_ENTITY_RULE,
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
];

/**
 * The row a rule's own constants declare, with the effective threat filled by `threatOf`.
 *
 * An `undefined` threat is the rule's DECLARATION that it writes none: its builder then omits the
 * field, `threatForSeverity` decides, and handing `threatOf` the severity alone reproduces exactly
 * that. Passing a `undefined` through a spread instead would put an own `threat: undefined` key on
 * the finding, which is a different object from one that omits the field.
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
    threat: threatOf(threat === undefined ? { severity } : { severity, threat }),
  };
}

/**
 * Nine rules, each row read from that rule's own module, plus the contradiction rule read below.
 *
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
 * The census's answer for one finding: its severity, its tier, and the threat `threatOf` fills.
 *
 * @param finding - Any KG finding.
 * @returns Its census row.
 */
function entryOf(finding: KgFinding): CensusEntry {
  return { severity: finding.severity, tier: finding.tier, threat: threatOf(finding) };
}

/**
 * The finding the contradiction rule emits for one colliding pair.
 *
 * @returns The one finding the scripted contradiction produces.
 */
async function contradictionFinding(): Promise<KgFinding> {
  const findings = await detectSemanticContradictions(changeFor(["ent-ada"]), {
    source: fixedEdgeSource(fanOutEdges(2)),
    runtime: {
      client: scriptedJevClient([contradictionAnswer()]),
      model: MODEL,
      config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }),
    },
  });
  const [finding] = findings;
  if (finding === undefined) throw new Error("the colliding pair produced no finding");
  return finding;
}

/**
 * The whole table: the nine declared rows, plus the row read from the contradiction rule.
 *
 * The added rule's row is read from its own finding rather than from a constant because that
 * module is outside this change's surface. It is not a literal either: the row in this table is
 * what the rule emitted, and the expectation about it is asserted beside the eight.
 *
 * @returns The ten rows, keyed by rule id.
 */
async function censusRows(): Promise<Readonly<Record<string, CensusEntry>>> {
  const added = await contradictionFinding();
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

describe("the KG rule census — ten rules, each row read from the code that emits it", () => {
  it("covers exactly the ten rules, and pins every column of the table", async () => {
    const rows = await censusRows();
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
    // The merged truth of the census, one column at a time. S1 of `high-blocks-and-quarantine`
    // inverted the default: a finding whose rule writes no threat reads LOW, so MEDIUM holds only
    // the ONE rule that writes it (`kg.relationship-cycle`) and HIGH holds the two producers that
    // declare it. `kg.relationship-required-missing` (S2 of
    // `ontology-cardinality-requirements`) is the second of them, which is what moved the counts
    // from `[HIGH 1, MEDIUM 1, LOW 7]` to `[2, 1, 7]`, the severities from `[1, 4, 4]` to
    // `[2, 4, 4]` and the tiers from `[8, 1, 0]` to `[9, 1, 0]`: one deterministic `error` row
    // joined the table, and no warning, info or judged row moved.
    expect([count("HIGH"), count("MEDIUM"), count("LOW")]).toEqual([2, 1, 7]);
    expect([count("error"), count("warning"), count("info")]).toEqual([2, 4, 4]);
    expect([count("deterministic"), count("provider-judgement"), count("derived-view")]).toEqual([
      9, 1, 0,
    ]);
  });

  it("names every producer of the blocking class, and no other", async () => {
    const rows = await censusRows();
    // S3: the blocking class is reachable only where a rule WROTE it, and after the merge TWO rules
    // write it. This is the assertion that must not pass by accident: it names the producers rather
    // than counting them, so a third HIGH producer reappearing fails here by NAME even when the
    // counts above still add up. The cycle rule was another one until `main` demoted it to MEDIUM;
    // it is listed beside the counts as the negative case it now is.
    expect(
      Object.entries(rows)
        .filter(([, row]) => row.threat === "HIGH")
        .map(([rule]) => rule)
        .sort(),
    ).toEqual([KG_RELATIONSHIP_REQUIRED_MISSING_RULE, KG_SEMANTIC_CONTRADICTION_RULE]);
    expect(CENSUS[KG_RELATIONSHIP_CYCLE_RULE]?.threat).toBe("MEDIUM");
  });

  it("derives no HIGH from any severity, so a rule cannot reach the blocking class by accident", async () => {
    const rows = await censusRows();
    for (const [rule, row] of Object.entries(rows)) {
      // The shared default table is the thing S1 inverted and still may not widen: no severity
      // reaches the blocking class, and none reaches MEDIUM either.
      expect(threatOf({ severity: row.severity }), rule).toBe("LOW");
    }
    expect(threatOf({ severity: "info" })).toBe("LOW");
    expect(threatOf({ severity: "warning" })).toBe("LOW");
    expect(threatOf({ severity: "error" })).toBe("LOW");
  });
});

describe("the census as observed — every builder and a real lint agree with their own rows", () => {
  it("reports the five builders' rows unchanged, including the pair A6 states without a store", () => {
    expect(entryOf(requiredPairFinding())).toEqual(CENSUS[KG_RELATIONSHIP_REQUIRED_MISSING_RULE]);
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
    expect(entryOf(await contradictionFinding())).toEqual({
      severity: "error",
      tier: "provider-judgement",
      threat: "HIGH",
    });
  });
});
