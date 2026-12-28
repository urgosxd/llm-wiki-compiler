/**
 * @file packages/llmwiki-kg/ts/src/core/lint/prose-finding-boundary.test.ts
 * @description T3 verifier probes: the shape a prose finding crosses at the MCP
 * `list_contradictions` reader, at resolution, and at the `auto_retired` sweep — the boundary
 * facts the store suite does not assert through those surfaces.
 *
 * ## What each probe pins, and why it is not a repeat
 *
 * 1. The MCP reader serves a KG row as EXACTLY its 21 keys with no `prose`, and a prose row as the
 *    same 21 keys with `prose` APPENDED LAST: the append-only DTO rule observed through the tool a
 *    client actually calls, not only through the store function.
 * 2. Resolving a prose finding with `keep_both` returns the same 21+`prose` shape with `prose` last,
 *    so the resolution path cannot drop or reorder the prose payload.
 * 3. A prose finding whose affected rows are two rejected relationship rows — the shape the sweep
 *    retires for a KG finding — keeps its `row_to_json` byte-identical across
 *    `retireStaleContradictionFindings`, still `reported` and unresolved.
 *
 * Every case drives the real writer (`persistContradictionFindings`) and reads through the public
 * surface: the MCP handler, the store's resolution outcome, or the table's own `row_to_json`.
 */
import { expect, it } from "vitest";

import { payloadOf } from "../../mcp-harness.js";
import { listContradictions } from "../../mcp/contradictions.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { retireStaleContradictionFindings } from "./contradiction-retirement.js";
import {
  persistContradictionFindings,
  resolveContradictionFinding,
} from "./contradiction-store.js";
import type { ContradictionFindingInput } from "./contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "./prose-contradiction-rule.js";

/** The 21 keys every stored finding serves, in the store's own order. */
const SERVED_KEYS = [
  "stackId",
  "findingId",
  "rule",
  "threat",
  "tier",
  "class",
  "subject",
  "message",
  "confidence",
  "classification",
  "severityBand",
  "explanation",
  "evidenceFingerprint",
  "status",
  "resolvedAt",
  "runs",
  "firstSeenAt",
  "lastSeenAt",
  "documentId",
  "affectedRelationshipIds",
  "refutedRelationshipIds",
];

/** The evidence reference the rows carry; no case here reads it back. */
const EVIDENCE = "ev1:0000000000000000";

/** One KG finding, as a producer hands it over. */
const KG_FINDING: ContradictionFindingInput = {
  id: "kgf:aaaaaaaaaaaaaaaa",
  rule: "kg.semantic-contradiction",
  severity: "warning",
  threat: "MEDIUM",
  tier: "provider-judgement",
  class: "relationship",
  subject: "subject CONTAINS object",
  message: "the KG pair disagrees",
};

/** One prose finding, as the prose rule hands it over. */
const PROSE_FINDING: ContradictionFindingInput = {
  id: "kgf:bbbbbbbbbbbbbbbb",
  rule: KG_PROSE_CONTRADICTION_RULE,
  severity: "warning",
  threat: "MEDIUM",
  tier: "provider-judgement",
  class: "prose",
  subject: '["concept-page",7,"doc.md",1,2,"abc"]',
  message: "the claim on concept-page contradicts the span doc.md names",
  classification: "contradicted",
  severityBand: "moderate",
  prose: {
    documentId: null,
    page: "concept-page",
    line: 7,
    claim: "The claim.",
    citation: "doc.md:1-2",
    fragment: "The source span.",
  },
};

/**
 * Persist findings into a fixture Stack through the real store writer.
 *
 * @param fixture - The fixture Stack to write into.
 * @param findings - The findings to store.
 */
async function persistFindings(
  fixture: KgAxisFixture,
  findings: readonly ContradictionFindingInput[],
): Promise<void> {
  await fixture.db.transaction((tx) =>
    persistContradictionFindings(tx, fixture.stackId, findings, EVIDENCE),
  );
}

/**
 * Ask the MCP `list_contradictions` handler for the Stack's served rows.
 *
 * @param fixture - The fixture Stack to read.
 * @returns The served rows, as a JSON client reads them.
 */
async function servedRows(fixture: KgAxisFixture): Promise<readonly Record<string, unknown>[]> {
  const answer = await listContradictions({ stackId: fixture.stackId }, { database: fixture.db });
  return payloadOf(answer) as readonly Record<string, unknown>[];
}

/**
 * The served row carrying `id`, refusing an absent one.
 *
 * @param rows - The served rows.
 * @param id - The finding id to pick.
 * @returns The row.
 */
function rowOf(rows: readonly Record<string, unknown>[], id: string): Record<string, unknown> {
  const row = rows.find((candidate) => candidate["findingId"] === id);
  if (row === undefined) throw new Error(`list_contradictions served no row ${id}`);
  return row;
}

it("serves a KG row as its 21 keys and no prose, and a prose row with prose LAST", async () => {
  await withKgAxisFixture("prose-boundary-read", async (fixture) => {
    await persistFindings(fixture, [KG_FINDING, PROSE_FINDING]);

    const rows = await servedRows(fixture);
    const kg = rowOf(rows, KG_FINDING.id);
    const prose = rowOf(rows, PROSE_FINDING.id);
    expect(Object.keys(kg)).toEqual(SERVED_KEYS);
    expect("prose" in kg).toBe(false);
    expect(Object.keys(prose)).toEqual([...SERVED_KEYS, "prose"]);
    expect(prose["prose"]).toEqual(PROSE_FINDING.prose);
  });
});

it("returns the same 21+prose shape, prose last, when a prose finding resolves keep_both", async () => {
  await withKgAxisFixture("prose-boundary-resolve", async (fixture) => {
    await persistFindings(fixture, [PROSE_FINDING]);

    const outcome = await fixture.db.transaction((tx) =>
      resolveContradictionFinding(tx, fixture.stackId, PROSE_FINDING.id, "keep_both"),
    );
    expect(outcome.kind).toBe("resolved");
    if (outcome.kind !== "resolved") return;
    expect(Object.keys(outcome.finding)).toEqual([...SERVED_KEYS, "prose"]);
    expect(outcome.finding.status).toBe("keep_both");
    expect(outcome.finding.prose).toEqual(PROSE_FINDING.prose);
  });
});

it("leaves a prose finding's row_to_json byte-identical across the auto_retired sweep", async () => {
  await withKgAxisFixture("prose-boundary-sweep", async (fixture) => {
    const entityIds = await fixture.entities([{ name: "a" }, { name: "b" }, { name: "c" }]);
    const edgeIds = await fixture.relationships(entityIds, [
      ["USES", 0, 1, "rejected"],
      ["USES", 1, 2, "rejected"],
    ]);
    await persistFindings(fixture, [
      {
        ...PROSE_FINDING,
        affectedRows: edgeIds.map((rowId) => ({ kind: "relationship" as const, rowId })),
      },
    ]);
    const snapshot = async (): Promise<string> => {
      const rows = await fixture.client<{ row: string }[]>`
        select row_to_json(f)::text as row from kg_contradiction_findings f
        where f.stack_id = ${fixture.stackId} and f.finding_id = ${PROSE_FINDING.id}`;
      return rows[0]?.row ?? "";
    };

    const before = await snapshot();
    await fixture.db.transaction((tx) => retireStaleContradictionFindings(tx, fixture.stackId));
    const after = await snapshot();

    expect(after).toBe(before);
    const parsed = JSON.parse(after) as Record<string, unknown>;
    expect(parsed["status"]).toBe("reported");
    expect(parsed["resolved_at"]).toBeNull();
  });
});
