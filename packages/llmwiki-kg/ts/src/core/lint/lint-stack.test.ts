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
});
