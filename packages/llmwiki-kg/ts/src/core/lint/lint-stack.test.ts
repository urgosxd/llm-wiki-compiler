/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-stack.test.ts
 * @description S7 and S8: ONE aggregate entry point over one Stack — every detector run once,
 * every measurement fed the findings of its own rule, and the nine axis records composed in one
 * fixed order.
 *
 * ## Why the composed list is asserted as a whole
 *
 * A caller that assembled its own axis list could silently omit one, and an axis that never
 * appears is the same defect as an axis that never reports — the reason the report declares its
 * order once. So the exact list is asserted, not a membership check: it pins the order, the
 * presence of every axis and the absence of a repeat in a single statement. The `Set` case then
 * states the no-duplicate half in the form a failure names directly.
 *
 * ## Why the one-detector half needs a fixture with a real finding
 *
 * An axis composed over an empty graph proves nothing about where its count came from. The
 * fixture therefore stores one entity no relationship touches, so A5 has exactly one finding to
 * count, and the case asserts that the composed finding list IS that finding and that the A5
 * record's count is that finding's count — the measurement over the detector, end to end.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { lintKgStack } from "./lint-stack.js";
import { deriveFindingId } from "./finding-id.js";
import type { KgFinding } from "./findings.js";

/** The nine axis ids the aggregate composes, in the order it must compose them. */
const PINNED_AXIS_ORDER = [
  "A5-orphan-entity",
  "A6-missing-relation",
  "A7-duplicate-entity",
  "A8-type-undeclared",
  "A8-type-unused",
  "A9-relationship-domain-range",
  "A10-graph-cycles",
  "A11-type-composition/entities",
  "A11-type-composition/relationships",
] as const;

/** Insert one entity and return its id. */
async function insertEntity(client: Sql, stackId: string, name: string): Promise<void> {
  await client`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, ${name}, 'SYSTEM')`;
}

/**
 * Build a Stack holding one entity nothing links, and lint it.
 *
 * @param slug - Name of the Stack; visible in a failure message.
 * @returns The composed lint result.
 */
async function lintOneOrphanStack(slug: string) {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    await insertEntity(client, stackId, "Ledger");
    return await lintKgStack(createDatabase(client), stackId);
  });
}

/**
 * A representative finding, with every field fixed, so its id can be pinned as a literal.
 *
 * The Stack id is a constant for the same reason: the derivation hashes it, and a random uuid from
 * a per-run database would make the literal unassertable and the pin worthless.
 */
const REPRESENTATIVE_FINDING: KgFinding = {
  rule: "kg.orphan-entity",
  severity: "info",
  tier: "deterministic",
  class: "entity",
  subject: "Ledger",
  message: 'entity "Ledger" has no relationship in this index',
  engine: "deterministic",
  assumption: "closed-world",
};

/** The Stack the literal id is derived for; a constant, because the id hashes it. */
const REPRESENTATIVE_STACK = "stack-under-guard";

/**
 * The id this exact content earns, measured from the code BEFORE `engine` and `assumption` existed.
 *
 * A literal rather than a recomputation: a test that recomputes the expected digest from the same
 * inputs a second time would agree with any derivation, including one that started hashing the two
 * new fields and so renamed every finding this repository ever emitted.
 */
const REPRESENTATIVE_ID = "kgf:1616bc7301a1b9a7";

describe("the composed lint — every axis once, in one fixed order", () => {
  it("composes exactly the nine axis ids, in order, with no axis appearing twice", async () => {
    const result = await lintOneOrphanStack("lint-stack-axis-order");

    expect(result.axes.map((axis) => axis.axis)).toEqual([...PINNED_AXIS_ORDER]);
    expect(new Set(result.axes.map((axis) => axis.axis)).size).toBe(PINNED_AXIS_ORDER.length);
  });
});

describe("the composed lint — one detector, one set of findings, one measurement", () => {
  it("carries the detectors' findings in rule order and counts them in the axis they belong to", async () => {
    const result = await lintOneOrphanStack("lint-stack-findings");

    // The Stack declares no ontology and holds no evidence, so A5's is the only rule that can
    // speak — and the composed list is exactly what its detector produced, unchanged.
    expect(result.findings.map((finding) => finding.rule)).toEqual(["kg.orphan-entity"]);
    const [orphans] = result.axes;
    expect(orphans?.count).toBe(result.findings.length);
    expect(orphans?.items.map((item) => item.id)).toEqual(
      result.findings.map((finding) => finding.subject),
    );
    // Every other axis is a refusal or a measurement of nothing over this Stack, never a count.
    for (const axis of result.axes.slice(1)) {
      expect(axis.count).toBe(0);
    }
  });

  it("serves every key it already served, plus the engine, the assumption and the declared tier", async () => {
    const result = await lintOneOrphanStack("lint-stack-fields");
    const [finding] = result.findings;
    if (finding === undefined) throw new Error("the fixture stored no finding");

    // The pre-existing keys and their values, one by one: S3 adds fields, it does not reword a
    // finding, and a reader's report must not change except by the two keys it asked for.
    expect(finding.rule).toBe("kg.orphan-entity");
    expect(finding.severity).toBe("info");
    expect(finding.tier).toBe("deterministic");
    expect(finding.class).toBe("entity");
    expect(finding.subject).toBe("Ledger");
    expect(finding.message).toBe('entity "Ledger" has no relationship in this index');
    expect(finding.id).toMatch(/^kgf:[0-9a-f]{16}$/);
    // The whole key set, which is what a serialiser hands a consumer: the six content keys, the
    // id, the two S3 fields, and `threat` — which is now PRESENT because this rule DECLARES `LOW`
    // (`rule-catalog.ts`). It is absent only on a finding whose rule declares no tier, and this
    // rule is deterministic, so its gravity is a property of the rule and not of this instance.
    expect(finding.threat).toBe("LOW");
    expect(Object.keys(finding).sort()).toEqual([
      "assumption",
      "class",
      "engine",
      "id",
      "message",
      "rule",
      "severity",
      "subject",
      "threat",
      "tier",
    ]);
  });
});

describe("S3 — the two new fields do not move a finding's id", () => {
  it("derives the exact id this content earned before the fields existed", () => {
    expect(deriveFindingId(REPRESENTATIVE_STACK, REPRESENTATIVE_FINDING, 0)).toBe(
      REPRESENTATIVE_ID,
    );
  });

  it("derives the same id when only the engine and the assumption differ", () => {
    // The derivation hashes `[stackId, rule, class, subject, message, occurrence]` and nothing
    // else, so a finding relabelled onto the other engine — a semantic judgement instead of a
    // declared constraint — keeps its id: the accept surface still names the same finding.
    const relabelled: KgFinding = {
      ...REPRESENTATIVE_FINDING,
      engine: "semantic",
      assumption: "open-world",
    };

    expect(deriveFindingId(REPRESENTATIVE_STACK, relabelled, 0)).toBe(REPRESENTATIVE_ID);
  });
});
