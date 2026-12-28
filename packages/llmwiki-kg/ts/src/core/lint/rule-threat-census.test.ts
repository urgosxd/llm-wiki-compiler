/**
 * @file packages/llmwiki-kg/ts/src/core/lint/rule-threat-census.test.ts
 * @description The tier axis over a REAL lint run: every finding a deterministic rule fires carries
 * the threat that rule declares, so `findingsByThreat` is populated and nothing is left untiered.
 *
 * ## What this file adds that `rule-tier-census.test.ts` cannot
 *
 * That census pins each rule's DECLARED row — severity, provenance tier, threat — and proves the
 * builders agree with it. It therefore passed while every finding in production carried no tier at
 * all: the constants said `undefined` and the census agreed that they said it. A table of rows is
 * not a measurement of a run.
 *
 * This file measures the RUN. It lints real fixtures, reduces the findings the way the job record
 * reduces them (`findingsByThreatOf`, reproduced here as {@link bucketsOf} because `@repo/kg` may not
 * import `@repo/wiki`), and asserts the property that was observed false in production:
 * `untieredCount === 0` over a run in which `findingsByThreat` is non-empty.
 *
 * ## Why the reduction is reproduced instead of imported
 *
 * The topology is one-way: `@repo/wiki` depends on nothing here, and this package depends on the
 * foundation alone. Importing the wiki package's reducer into a KG test would invert that. The
 * arithmetic is four lines and it is pinned in BOTH places deliberately — the wiki-side copy is
 * asserted against real `LintResult`s in `lint-findings.test.ts`, and this one against real
 * `KgFinding`s, so a reducer that stopped counting a level would move one of the two.
 */

import { threatOf } from "@repo/foundation";
import type { Threat } from "@repo/foundation";
import { describe, expect, it } from "vitest";

import { RULE_ANCHORS } from "../../mcp/accept-finding.js";
import type { RuleId } from "../../mcp/accept-finding.js";
import { SERVICE_ROWS, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { KG_ORPHAN_ENTITY_RULE } from "./orphan-entity.js";
import type { KgFinding } from "./findings.js";
import { lintKgStack } from "./lint-stack.js";
import {
  DETERMINISTIC_RULE_IDS,
  RULE_THREATS,
  SEMANTIC_RULE_IDS,
  type DeterministicRuleId,
  type SemanticRuleId,
} from "./rule-catalog.js";

/** The relationship type the fixtures declare acyclic; every edge of the cycle carries it. */
const TYPE = "DEPENDS_ON";

/**
 * The counts a job record publishes for one run, reduced from the findings themselves.
 *
 * The same shape and the same arithmetic as `findingsByThreatOf`
 * (`packages/wiki/src/services/ingest/jobs/lint-findings.ts`): a level is counted only when a finding
 * DECLARED it, and a finding declaring none increments `untieredCount` instead of any bucket.
 *
 * @param findings - The findings one run reported.
 * @returns One count per declared level, and how many findings declared none.
 */
function bucketsOf(findings: readonly KgFinding[]): {
  readonly counts: Partial<Record<Threat, number>>;
  readonly untieredCount: number;
} {
  const counts: Partial<Record<Threat, number>> = {};
  let untieredCount = 0;
  for (const finding of findings) {
    const level = threatOf(finding);
    if (level === undefined) {
      untieredCount += 1;
      continue;
    }
    counts[level] = (counts[level] ?? 0) + 1;
  }
  return { counts, untieredCount };
}

/**
 * The findings of one Stack whose declaration names an acyclic type.
 *
 * Fires the four rules a stored declaration can reach: a cycle in the declared-acyclic type, a
 * stored type the declaration does not name, the declared type no row uses, and an entity no
 * accepted edge names.
 *
 * @returns Every finding that lint reported over those rows.
 */
async function cycleStackFindings(): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture("rule-threat-cycle", async (fixture) => {
    await fixture.ontology({
      entityTypes: ["SERVICE", "LEDGER"],
      relationshipTypes: [TYPE],
      acyclicRelationshipTypes: [TYPE],
    });
    const ids = await fixture.entities([...SERVICE_ROWS, { name: "ledger", type: "UNKNOWN" }]);
    const [a = "", b = "", c = ""] = ids;
    await fixture.relationships([a, b, c], [
      [TYPE, 0, 1],
      [TYPE, 1, 2],
      [TYPE, 2, 0],
    ]);
    return (await lintKgStack(fixture.db, fixture.stackId)).findings;
  });
}

/**
 * The findings of one Stack whose declaration names NO acyclic relationship type.
 *
 * This is the state `kg.ontology-acyclicity-undeclared` reports, and it cannot be provoked in the
 * same Stack as a cycle: the rule fires exactly when there is no declared acyclic type, so a
 * fixture that carries one would silence it. One Stack per state, deliberately.
 *
 * @returns Every finding that lint reported over those rows.
 */
async function undeclaredAcyclicityFindings(): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture("rule-threat-undeclared-acyclicity", async (fixture) => {
    await fixture.ontology({ entityTypes: ["SERVICE"], relationshipTypes: [TYPE] });
    const ids = await fixture.entities([{ name: "service a" }, { name: "service b" }]);
    await fixture.relationships([ids[0] ?? "", ids[1] ?? ""], [[TYPE, 0, 1]]);
    return (await lintKgStack(fixture.db, fixture.stackId)).findings;
  });
}

/**
 * The ids this package can mint, as the MCP layer's hand-written union names them.
 *
 * A type-level assertion, which is the whole point: `RuleId` grows in `mcp/accept-finding.ts` when a
 * detector is added, and this catalogue must classify the new id. If it does not, `Exclude` below is
 * not `never` and `typecheck:tests` fails — a compile error, not a runtime throw and not a silent
 * `undefined`. Core may not import the MCP layer, which is why the assertion lives here.
 */
type UnclassifiedRuleId = Exclude<
  RuleId,
  DeterministicRuleId | SemanticRuleId
>;

/** `never` exactly while every minted id is classified as one engine or the other. */
type EveryIdIsClassified = [UnclassifiedRuleId] extends [never] ? true : never;

/** Built, so the assertion is a compile error rather than a comment. */
const EVERY_ID_IS_CLASSIFIED: EveryIdIsClassified = true;

/**
 * An id that landed on BOTH sides of the split, which the map would then describe twice.
 *
 * `Extract` is `never` while the two tuples are disjoint. `Record<never, never>` is satisfiable by
 * the empty object and by nothing else, so an overlapping id makes the literal below unbuildable —
 * a compile error, not a comment asserting a property nobody checks.
 */
type OverlappingRuleId = Extract<DeterministicRuleId, SemanticRuleId>;

/** Built empty, and the count below pins that nothing had to be added to build it. */
const DISJOINT_SPLIT: Record<OverlappingRuleId, never> = {};
const DISJOINT_SPLIT_SIZE: number = Object.keys(DISJOINT_SPLIT).length;

describe("the KG tier axis — the catalogue is total, and the two engines cannot blur", () => {
  it("classifies every id the package can mint, and no id twice", () => {
    expect(EVERY_ID_IS_CLASSIFIED).toBe(true);
    expect(DISJOINT_SPLIT_SIZE).toBe(0);
    // The runtime half, over the registry the MCP layer serves: the two halves together are exactly
    // the rules that layer knows about, so neither a missing id nor an id in both halves can pass.
    const classified = [...DETERMINISTIC_RULE_IDS, ...SEMANTIC_RULE_IDS].sort();
    expect(classified).toEqual(Object.keys(RULE_ANCHORS).sort());
    expect(new Set(classified).size).toBe(classified.length);
    // The counts this assignment is reported with: eleven deterministic ids (which already include
    // the rejected-only state the merge brought in and the maximum-exceeded state that split the
    // cardinality adapter's one rule in two), and three semantic ones after
    // `odd/tasks/node-pass-cull.md` S1 removed `kg.semantic-node-conflict` and T3 added the prose
    // rule.
    expect(DETERMINISTIC_RULE_IDS).toHaveLength(11);
    expect(SEMANTIC_RULE_IDS).toHaveLength(3);
  });

  it("declares one tier for every deterministic id and none for a semantic one", () => {
    expect(Object.keys(RULE_THREATS).sort()).toEqual([...DETERMINISTIC_RULE_IDS].sort());
    for (const [rule, threat] of Object.entries(RULE_THREATS)) {
      expect(["HIGH", "MEDIUM", "LOW"], rule).toContain(threat);
    }
    // The semantic rules are absent by design: their threat is a per-finding judgement, and a default
    // here would be a verdict invented where the engine already stated one.
    for (const semantic of SEMANTIC_RULE_IDS) {
      expect(Object.keys(RULE_THREATS)).not.toContain(semantic);
    }
  });
});

describe("the KG tier axis as measured — a real lint run leaves nothing untiered", () => {
  it("populates findingsByThreat and reports untieredCount 0 over a cycle Stack", async () => {
    const findings = await cycleStackFindings();
    const { counts, untieredCount } = bucketsOf(findings);
    expect(findings.length).toBeGreaterThan(0);
    // The defect: every finding of this run used to declare no tier, so this was `counts === {}`
    // and `untieredCount === findings.length`.
    expect(Object.keys(counts).length).toBeGreaterThan(0);
    expect(untieredCount).toBe(0);
    // The invariant, over the run: every finding lands in exactly one of the two halves.
    const counted = Object.values(counts).reduce((sum, value) => sum + (value ?? 0), 0);
    expect(counted + untieredCount).toBe(findings.length);
    // And each finding carries the tier its own rule declares, not merely SOME tier.
    for (const finding of findings) {
      expect(threatOf(finding), finding.rule).toBe(
        RULE_THREATS[finding.rule as DeterministicRuleId],
      );
    }
  });

  it("tiers the missing-acyclicity finding above the orphan it used to render beside", async () => {
    const findings = await undeclaredAcyclicityFindings();
    const { counts, untieredCount } = bucketsOf(findings);
    const acyclicity = findings.filter(
      (finding) => finding.rule === "kg.ontology-acyclicity-undeclared",
    );
    expect(acyclicity).toHaveLength(1);
    // `MEDIUM`, not `HIGH`: `HIGH` is the tier that REFUSES an ingest, and this rule fires on every
    // Stack that declares no acyclic type, so promoting it would refuse the common case over a
    // declaration no ruling on the document could fix (see the constant's doc).
    expect(threatOf(acyclicity[0] as KgFinding)).toBe("MEDIUM");
    expect(untieredCount).toBe(0);
    // `info` severity, `MEDIUM` tier: the two axes say different things about the same finding,
    // which is why this rule could not be expressed while a tier was derived from loudness. And it
    // still outranks the orphan it used to render beside — the flat list this unit removes.
    expect(acyclicity[0]?.severity).toBe("info");
    expect(counts.HIGH).toBeUndefined();
    expect(RULE_THREATS[KG_ORPHAN_ENTITY_RULE]).toBe("LOW");
  });
});
