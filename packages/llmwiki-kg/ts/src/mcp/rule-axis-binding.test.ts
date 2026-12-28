/**
 * @file packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.test.ts
 * @description S2 and S4: every rule the anchor registry classifies is BOUND — either to the
 * health axis that measures it, or to a declared absence with a grounded reason — and no binding
 * names an axis a served report does not carry.
 *
 * ## Why the key set is compared with `RULE_ANCHORS` and not with a list written here
 *
 * A rule id added to the lint and to the anchor registry but not to the binding would leave the
 * question answered for eight rules and unaskable for the ninth — the undeclared absence S2
 * describes. A literal list in this suite would have to be edited in the same commit as the
 * registry it is meant to guard, so it would guard nothing. Comparing the two registries with each
 * other means the only way to make this pass is to DECLARE the new rule, and the declaration's own
 * type refuses the alternative: `Readonly<Record<RuleId, RuleAxisBinding>>` is a compile error
 * until every member is bound, to an axis or to an absence.
 *
 * ## Why a second case pins the key set against the modules that MINT the ids
 *
 * `RuleId` above is hand-written on purpose — it is what makes the registries total — so the
 * comparison with `RULE_ANCHORS` has a blind spot: a rule added to its owning module but never
 * added to that union would compile, would stay out of `RULE_ANCHORS`, and would agree with a
 * binding that also never heard of it. The two registries drifting together is precisely the
 * undeclared absence S2 exists to kill. So the case below takes the fourteen rule constants from
 * the modules that export them and requires the binding's keys to be that set: a fifteenth rule
 * constant fails the pin before anyone remembers to widen the union.
 *
 * ## Why the absence arm is asserted as a SHAPE and not as a string
 *
 * S2's complaint was that "an undeclared absence and a declared exclusion look identical to a
 * test". So an absence case asserts the arm (`kind`), a non-blank `reason`, the ABSENCE of an
 * `axis` key, and that the two absence reasons are not the same sentence — a rule whose absence
 * was merely not mentioned fails every one of those.
 *
 * ## Why a served report is measured instead of the axis ids being trusted
 *
 * A declaration naming an axis no module produces would read as covered while covering nothing,
 * which is the same false green at one remove. So the axis ids a served report carries are measured
 * here, through `measureStackHealth` — the entry point the graph health route runs, whose axes
 * include the nine the lint composes — and every axis a binding names must be one of them. The
 * fixture Stack declares an ontology with an acyclic relationship type, so A8, A9 and A10 are
 * MEASURED records there rather than refusals: an axis id carried only by a refusal would leave
 * open whether the measurement side of it exists at all.
 */
import { describe, expect, it } from "vitest";

import { measureStackHealth } from "../core/health/report.js";
import { MISSING_RELATION_AXIS, ORPHAN_ENTITY_AXIS } from "../core/lint/axis-identity.js";
import { GRAPH_CYCLES_AXIS } from "../core/lint/cycle-axis.js";
import { KG_MISSING_RELATION_RULE } from "../core/lint/missing-relation.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_RULE,
} from "../core/lint/orphan-entity.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../core/lint/relationship-consistency.js";
import { RELATIONSHIP_CONSISTENCY_AXIS } from "../core/lint/relationship-consistency-axis.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../core/lint/prose-contradiction-rule.js";
import {
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_SEMANTIC_TYPE_MISMATCH_RULE,
} from "../core/lint/semantic-contradiction.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
} from "../core/lint/type-consistency.js";
import { TYPE_UNDECLARED_AXIS, TYPE_UNUSED_AXIS } from "../core/lint/type-consistency-axis.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
} from "../core/rdf/rules.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import { RULE_ANCHORS } from "./accept-finding.js";
import type { RuleId } from "./accept-finding.js";
import { RULE_AXIS_BINDING } from "./rule-axis-binding.js";

/**
 * The axis each covered rule is declared against, spelled by the axis's OWN module.
 *
 * Imported rather than typed as a literal here, because a literal in this suite and a literal in
 * the declaration would drift together and agree with each other: the case compares the
 * declaration with the modules that produce the records, which is the only pair that can disagree.
 */
const AXIS_OF_RULE: Readonly<Partial<Record<RuleId, string>>> = {
  [KG_ORPHAN_ENTITY_RULE]: ORPHAN_ENTITY_AXIS,
  [KG_MISSING_RELATION_RULE]: MISSING_RELATION_AXIS,
  [KG_RELATIONSHIP_DOMAIN_RANGE_RULE]: RELATIONSHIP_CONSISTENCY_AXIS,
  [KG_RELATIONSHIP_CYCLE_RULE]: GRAPH_CYCLES_AXIS,
  [KG_TYPE_UNDECLARED_RULE]: TYPE_UNDECLARED_AXIS,
  [KG_TYPE_UNUSED_RULE]: TYPE_UNUSED_AXIS,
};

/**
 * The eight rules the lint emits with no axis measuring them; S2 names the first, L3 the second.
 *
 * `kg.orphan-entity-rejected-only` is the newest of the KG rows: its detector IS A5's, and it is
 * deliberately not counted into `A5-orphan-entity`'s numerator (see `rule-axis-binding.ts` for the
 * reason in full). The prose rule joins them last: its subject is a wiki page paragraph, not a row.
 */
const AXIS_LESS_RULES: readonly RuleId[] = [
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_SEMANTIC_TYPE_MISMATCH_RULE,
  KG_PROSE_CONTRADICTION_RULE,
];

/**
 * The axis ids a served health report carries for a Stack that declares an ontology.
 *
 * The declaration names one acyclic relationship type so A10 measures instead of refusing, and one
 * entity of the declared type with one edge of the declared relationship type so A8's two
 * directions and A9 have figures to compare rather than an empty population.
 *
 * @returns The `axis` of every record in the report, in the report's own order.
 */
async function servedAxisIds(): Promise<readonly string[]> {
  return await withKgAxisFixture("rule-axis-binding-served", async ({ db, stackId, build }) => {
    await build({
      ontology: {
        entityTypes: ["ORGANIZATION"],
        relationshipTypes: ["SUPPLIES"],
        acyclicRelationshipTypes: ["SUPPLIES"],
      },
      entityTypes: ["ORGANIZATION"],
      relationships: [["SUPPLIES", 0, 0]],
    });
    const report = await measureStackHealth(db, stackId);
    return report.axes.map((axis) => axis.axis);
  });
}

describe("the rule → axis declaration — exhaustive over the rules the registry classifies", () => {
  it("keys the binding by exactly the rule ids the anchor registry keys", () => {
    // Both directions in one assertion: a rule bound but unclassified and a rule classified but
    // unbound are one failure of the same kind, and the sorted key lists name both.
    expect(Object.keys(RULE_AXIS_BINDING).sort()).toEqual(Object.keys(RULE_ANCHORS).sort());
  });
});

describe("the rule → axis declaration — exhaustive over the rule constants themselves", () => {
  it("keys the binding by exactly the fourteen rule constants their own modules export", () => {
    // The registry comparison above cannot see a rule nobody added to the hand-written `RuleId`
    // union; the modules that mint the ids can. Spelled from the imports and never as a literal,
    // because a literal here would have to be edited in the same commit as the module it guards.
    const minted = [
      KG_ORPHAN_ENTITY_RULE,
      KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
      KG_MISSING_RELATION_RULE,
      KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
      KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
      KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
      KG_RELATIONSHIP_UNATTRIBUTED_RULE,
      KG_RELATIONSHIP_CYCLE_RULE,
      KG_TYPE_UNDECLARED_RULE,
      KG_TYPE_UNUSED_RULE,
      KG_ONTOLOGY_ACYCLICITY_RULE,
      KG_SEMANTIC_CONTRADICTION_RULE,
      KG_SEMANTIC_TYPE_MISMATCH_RULE,
      KG_PROSE_CONTRADICTION_RULE,
    ].sort();

    expect(minted).toHaveLength(14);
    expect(Object.keys(RULE_AXIS_BINDING).sort()).toEqual(minted);

    // And the split is still six measured against eight declared, so a new id cannot be absorbed
    // into the wrong arm of the union while the key set stays right.
    const arms = Object.values(RULE_AXIS_BINDING);
    expect(arms.filter((binding) => binding.kind === "axis")).toHaveLength(6);
    expect(arms.filter((binding) => binding.kind === "absence")).toHaveLength(8);
  });
});

describe("the rule → axis declaration — a covered rule names its own axis module's id", () => {
  it("binds each measured rule to the axis id that module exports, for all six", () => {
    const covered = Object.keys(AXIS_OF_RULE) as RuleId[];
    expect(covered).toHaveLength(6);

    for (const rule of covered) {
      const binding = RULE_AXIS_BINDING[rule];
      if (binding.kind !== "axis") throw new Error(`${rule} declares an absence, not an axis`);
      expect(binding.axis).toBe(AXIS_OF_RULE[rule]);
    }
  });
});

describe("the rule → axis declaration — the eight rules no axis measures say so", () => {
  it("carries the absence arm, with a non-blank reason and no axis, for each of them", () => {
    const reasons: string[] = [];

    for (const rule of AXIS_LESS_RULES) {
      const binding = RULE_AXIS_BINDING[rule];
      if (binding.kind !== "absence") throw new Error(`${rule} declares an axis, not an absence`);
      expect("axis" in binding).toBe(false);
      expect(binding.reason.trim().length).toBeGreaterThan(0);
      reasons.push(binding.reason);
    }

    // One absence, one sentence: two different absences stated in the same words would be as
    // unreadable as the undeclared absence S2 reported.
    expect(new Set(reasons).size).toBe(AXIS_LESS_RULES.length);
  });
});

describe("the rule → axis declaration — no binding names an axis nothing serves", () => {
  it("names only axis ids a served health report carries, and six of them", async () => {
    const served = await servedAxisIds();
    const declared = Object.values(RULE_AXIS_BINDING).flatMap((binding) =>
      binding.kind === "axis" ? [binding.axis] : [],
    );

    expect(declared).toHaveLength(6);
    expect(new Set(declared).size).toBe(6);
    for (const axis of declared) expect(served).toContain(axis);
  });
});
