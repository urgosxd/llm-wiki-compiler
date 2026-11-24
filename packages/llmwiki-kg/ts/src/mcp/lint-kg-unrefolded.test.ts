/**
 * @file packages/llmwiki-kg/ts/src/mcp/lint-kg-unrefolded.test.ts
 * @description S3: the three of the nine served axis records `lint_kg` does NOT re-measure are
 * DECLARED, with a reason each, and both halves of that declaration are pinned against what the
 * tool actually serves.
 *
 * ## Why the declaration needed a reader
 *
 * `lint_kg` re-measures six records from the filtered findings and leaves three exactly as the
 * aggregate composed them. That asymmetry was correct and was stated only in a comment, so nothing
 * could tell "declared and deliberately excluded" from "nobody got to it": the omission was
 * unreadable by every test. `UNREFOLDED_AXES` (in `lint-kg.ts`) turns the claim into data — each
 * unrefolded record keyed by the id constant its own module exports, with the grounded reason
 * acceptance cannot move it — and this suite is its reader.
 *
 * ## Why the six re-measured ids are imported here and never typed as literals
 *
 * The pins below compare the declaration with what the tool SERVES, and a literal in this file and
 * a literal in the declaration would drift together and agree with each other whatever either said.
 * So the six come from the axis modules that own the strings, and the declaration comes from the
 * tool. The only pair left that can disagree is the one that matters.
 *
 * ## Why the second case pins the key set against the modules that MINT the ids
 *
 * The complement above is necessary and not sufficient: it derives the expected keys from a local
 * list, so a fourth unrefolded axis — one that a future refold reached and this declaration never
 * heard of — would leave the assertion agreeing with itself. The case below imports the three ids
 * from their owning modules and requires the declaration's keys to be exactly that set, so an axis
 * module gaining a fourth unrefolded record fails here rather than passing quietly.
 *
 * ## Why the second case runs the tool twice over ONE Stack
 *
 * "This record cannot move" is a claim about a run that accepted a finding, so it needs the same
 * Stack before and after: run 1 is taken while nothing is accepted — which is the unfiltered path,
 * where the tool serves the aggregate's own serialisation — and run 2 after `accept_finding`. A
 * second Stack with the same rows would compare two compositions rather than two runs, and the
 * acceptance is what the claim is about.
 *
 * ## Why the comparison is proved able to move
 *
 * A byte comparison that no record could ever fail is worth nothing, so the same serialisation is
 * run through A5 — the record the acceptance DOES move — and required to differ. The refolded count
 * is pinned twice beside it (2 before, 1 after) so "the filter ran" is not inferred from the
 * difference alone.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import {
  DUPLICATE_ENTITY_AXIS,
  MISSING_RELATION_AXIS,
  ORPHAN_ENTITY_AXIS,
} from "../core/lint/axis-identity.js";
import { GRAPH_CYCLES_AXIS } from "../core/lint/cycle-axis.js";
import { RELATIONSHIP_CONSISTENCY_AXIS } from "../core/lint/relationship-consistency-axis.js";
import {
  ENTITY_COMPOSITION_AXIS,
  RELATIONSHIP_COMPOSITION_AXIS,
} from "../core/lint/type-composition-axis.js";
import { TYPE_UNDECLARED_AXIS, TYPE_UNUSED_AXIS } from "../core/lint/type-consistency-axis.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { withKgAxisFixture, type EntityRow } from "../testing/kg-axis-suite.js";
import { UNREFOLDED_AXES } from "./lint-kg.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "lint-kg-unrefolded-test-client";

/**
 * The six served records `lint_kg` RE-MEASURES from the filtered findings, spelled by the axis
 * modules that own the ids.
 *
 * The counterpart of `UNREFOLDED_AXES`: the first case turns the pair into the statement "the
 * declaration is exactly the complement of these six among the nine served ids".
 */
const REFOLDED_AXES: readonly string[] = [
  ORPHAN_ENTITY_AXIS,
  MISSING_RELATION_AXIS,
  TYPE_UNDECLARED_AXIS,
  TYPE_UNUSED_AXIS,
  RELATIONSHIP_CONSISTENCY_AXIS,
  GRAPH_CYCLES_AXIS,
];

/**
 * A declaration naming one entity type, one relationship type and calling that type acyclic.
 *
 * A Stack that declares nothing would serve A11 as two refusals, and a refusal is unchanged by
 * construction — so the byte-identical pin would say nothing about the composed figure it exists to
 * protect. With this declaration both A11 records are measured over stored rows.
 */
const ACYCLIC_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: ["DEPENDS_ON"],
  acyclicRelationshipTypes: ["DEPENDS_ON"],
};

/**
 * The two unlinked entities the record case stores: `Beacon` sorts before `Ledger`, and both carry
 * the type the declaration names, so A11 composes over rows rather than refusing.
 */
const TWO_DECLARED_ORPHANS: readonly EntityRow[] = [
  { name: "Beacon", type: "SERVICE" },
  { name: "Ledger", type: "SERVICE" },
];

/** One served finding, narrowed to the fields these cases read. */
interface ServedFinding {
  readonly id: string;
  readonly subject: string;
}

/** One served axis, narrowed to the fields these cases read. */
interface ServedAxis {
  readonly axis: string;
  readonly count: number;
  readonly items: readonly { readonly id: string }[];
}

/** The lint's own answer, narrowed to the fields these cases read. */
interface LintPayload {
  readonly findings: readonly ServedFinding[];
  readonly axes: readonly ServedAxis[];
}

/** The `lint_kg` report for one Stack, read through the surface an agent would use. */
async function reportOf(client: Client, stackId: string): Promise<LintPayload> {
  return payloadOf(await client.callTool({ name: "lint_kg", arguments: { stackId } })) as LintPayload;
}

/**
 * One served axis record, refusing an axis id the report does not carry.
 *
 * The refusal is the point: a `find` that answered `undefined` would let two absent records compare
 * equal to each other, and "the record did not move" would be true of a record that is not there.
 *
 * @param payload - The report the record is read from.
 * @param axis - The axis id to find.
 * @returns The record, narrowed to the fields these cases read.
 */
function servedAxis(payload: LintPayload, axis: string): ServedAxis {
  const record = payload.axes.find((candidate) => candidate.axis === axis);
  if (record === undefined) throw new Error(`the report serves no ${axis} record`);
  return record;
}

/**
 * One Stack's report before and after accepting one of its own orphan findings.
 *
 * Run 1 is taken while nothing is accepted, which is the unfiltered path — the tool serves the
 * aggregate's own serialisation there — and run 2 after `accept_finding`. Two cases read the same
 * pair, so the acceptance is spelled once: a second copy would be a second spelling of the step
 * those cases exist to describe, and a step that drifted in one of them would leave the other
 * agreeing with itself.
 *
 * @param slug - The Stack's own name, unique per case: the per-run database is shared by every
 *   file of a run, and `stacks.domain` is unique, so two cases naming one slug collide.
 * @returns Both reports of the ONE Stack, in the order they were taken.
 */
async function reportsAroundAcceptance(slug: string): Promise<{
  readonly before: LintPayload;
  readonly after: LintPayload;
}> {
  return await withKgAxisFixture(slug, async (fixture) => {
    await fixture.ontology(ACYCLIC_ONTOLOGY);
    await fixture.entities(TWO_DECLARED_ORPHANS);
    const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
    try {
      const before = await reportOf(mcp.client, fixture.stackId);
      const accepted = before.findings.find((finding) => finding.subject === "Ledger")?.id ?? "";
      const answer = await mcp.client.callTool({
        name: "accept_finding",
        arguments: { stackId: fixture.stackId, findingId: accepted },
      });
      expect(payloadOf(answer)).toMatchObject({ outcome: "accepted" });
      return { before, after: await reportOf(mcp.client, fixture.stackId) };
    } finally {
      await mcp.close();
    }
  });
}

/**
 * Assert one declared record came back byte-identical across a filtering run, naming no finding.
 *
 * Byte-identical and not merely equal: the record the filtered run serves has to be the one the
 * unfiltered run served, so a refold that touched it would show here and nowhere else. The second
 * half states WHY it cannot move — a record whose items named findings would have to be re-measured
 * from the shorter list beside it.
 *
 * @param before - The Stack's unfiltered report.
 * @param after - The same Stack's report once a finding was accepted.
 * @param axis - The declared axis id to compare.
 */
function expectUnmovedRecord(before: LintPayload, after: LintPayload, axis: string): void {
  expect(JSON.stringify(servedAxis(after, axis))).toBe(JSON.stringify(servedAxis(before, axis)));
  const items = servedAxis(after, axis).items.map((item) => item.id);
  const movingIds = before.findings.map((finding) => finding.id);
  expect(items.filter((id) => movingIds.includes(id))).toEqual([]);
}

describe("lint_kg — the unrefolded declaration is pinned by the ids' own modules (S3)", () => {
  it("keys UNREFOLDED_AXES by exactly the three axis constants their modules export", () => {
    // Data only, no fixture: this case is about which records are declared, not about a run.
    const minted = [
      DUPLICATE_ENTITY_AXIS,
      ENTITY_COMPOSITION_AXIS,
      RELATIONSHIP_COMPOSITION_AXIS,
    ].sort();

    expect(minted).toHaveLength(3);
    expect(Object.keys(UNREFOLDED_AXES).sort()).toEqual(minted);
  });
});

describe("lint_kg — the records acceptance cannot move are declared, and they stay put (S3)", () => {
  it("declares exactly the served ids it does not refold, and none of the six it does", async () => {
    await withKgAxisFixture("lint-kg-unrefolded-set", async (fixture) => {
      await fixture.entities([{ name: "Ledger", type: "SYSTEM" }]);
      const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
      try {
        const served = (await reportOf(mcp.client, fixture.stackId)).axes.map((axis) => axis.axis);
        const declared = Object.keys(UNREFOLDED_AXES);

        expect(served).toHaveLength(9);
        for (const axis of REFOLDED_AXES) expect(declared).not.toContain(axis);
        // One assertion, both directions: a served record left undeclared and a declaration naming
        // a record nothing serves are the same failure — the declaration stopped describing what is
        // served — and the sorted lists name every id that moved. A tenth axis is caught here.
        expect([...declared].sort()).toEqual(
          served.filter((axis) => !REFOLDED_AXES.includes(axis)).sort(),
        );
        // And every entry says WHY in words: a declared record with a blank reason is the undeclared
        // absence this declaration exists to end, wearing a key.
        for (const declaration of Object.values(UNREFOLDED_AXES)) {
          expect(declaration.reason.trim().length).toBeGreaterThan(0);
        }
      } finally {
        await mcp.close();
      }
    });
  });

  it("shrinks the findings and the refolded record once a finding is accepted", async () => {
    const { before, after } = await reportsAroundAcceptance("lint-kg-unrefolded-move");

    // Non-vacuity for the byte-identical pin beside this case: the filter ran, and the record that
    // DOES derive from findings moved with it.
    expect(after.findings).toHaveLength(before.findings.length - 1);
    expect(servedAxis(before, ORPHAN_ENTITY_AXIS).count).toBe(2);
    expect(servedAxis(after, ORPHAN_ENTITY_AXIS).count).toBe(1);
    // And the comparison that case makes is proved able to move: through a REFOLDED record it
    // differs, so "byte-identical" over the declared ones is not true of every record.
    expect(JSON.stringify(servedAxis(after, ORPHAN_ENTITY_AXIS))).not.toBe(
      JSON.stringify(servedAxis(before, ORPHAN_ENTITY_AXIS)),
    );
  });

  it("keeps every declared record byte-identical to the unfiltered run of the same Stack", async () => {
    const { before, after } = await reportsAroundAcceptance("lint-kg-unrefolded-identical");
    const declared = Object.keys(UNREFOLDED_AXES);

    expect(declared.length).toBeGreaterThan(0);
    for (const axis of declared) expectUnmovedRecord(before, after, axis);
  });
});

