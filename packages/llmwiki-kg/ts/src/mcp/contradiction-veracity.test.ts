/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.test.ts
 * @description T5 of the contradiction-surfaces feature: the DERIVED veracity view over
 * `kg_contradiction_verdicts`, and the zero it refuses to answer.
 *
 * ## Why the source is the verdict table and never `contradiction_cases`
 *
 * `contradiction_cases` has NO production writer — `openCase` is reached only by a test harness and
 * `routes/ingest/compile-stages.ts` writes verdicts and never a case — so a count over it would
 * report zeros for a Stack nobody wrote. The verdict table is the one production fills, and it is
 * what every case below populates.
 *
 * ## Why the population is STATED and a zero population REFUSES
 *
 * `Zero rows read is not zero contradictions.` A table of zeros cannot distinguish "I read this
 * Stack and found nothing" from "I read nothing at all", so a Stack with no verdict row is refused
 * with a named sentence instead of answered: an empty breakdown must never be read as a clean
 * Stack. The refusal case asserts the exact message AND that no breakdown travels with it.
 *
 * ## Why the rows are written by the store's own writer
 *
 * `persistContradictionVerdicts` is the production write path, so the population under test is the
 * shape the product stores rather than a hand-built INSERT. Two of the five rows are shapes only an
 * older writer produces — an `edge-pair` verdict with no anchor (every row that predates the
 * anchor) and the HISTORICAL `node-node` kind, which is anchorless by design and stays readable
 * after `odd/tasks/node-pass-cull.md` S1 removed its family — and the writer's own input type is
 * what states they are storable.
 *
 * ## Why nothing is asserted about a confidence
 *
 * The view refuses a scalar on this feature's own terms, so the assertions pin the WHOLE key set at
 * every level and separately assert the payload carries neither `confidence` nor `sufficiency`
 * anywhere: a later "average confidence" field would fail both.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once.
import "../core/extraction-provider-env.js";

import { persistContradictionVerdicts } from "../core/lint/contradiction-verdict-store.js";
import type {
  ContradictionVerdictInput,
  StoredVerdictKind,
} from "../core/lint/contradiction-verdict-store.js";
import { callTool } from "./dispatch.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import {
  createStack,
  database,
  deleteFixtureRows,
  skipReason,
  useDomainPrefix,
} from "../routes/ingest-harness.js";

useDomainPrefix("contradiction-veracity");

/** The tool under test, spelled once so a rename cannot leave a case asking a dead name. */
const TOOL = "contradiction_veracity";

/** What the population states in words, pinned: a bare figure has no unit. */
const POPULATION_LABEL =
  "every kg_contradiction_verdicts row this Stack stores, each one counted under the" +
  " classification, the severity band and the rule the model answered";

/** The bucket a NULL judgement column is counted under, so the buckets sum to the population. */
const UNANSWERED = "unanswered";

/** One served view, as a client reads it. */
interface View {
  readonly stackId: string;
  readonly population: {
    readonly table: string;
    readonly verdictRowsRead: number;
    readonly label: string;
  };
  readonly byClassification: Readonly<Record<string, number>>;
  readonly bySeverityBand: Readonly<Record<string, number>>;
  readonly byRule: Readonly<Record<string, number>>;
  readonly anchors: {
    readonly nullAnchor: number;
    readonly notEdgePair: number;
    readonly recordedPair: number;
  };
}

/** One served verdict row, as the sibling reader serves it. */
type ServedVerdict = Record<string, unknown>;

/**
 * One verdict row, with every field the store requires and the fixture's own judgement.
 *
 * @param candidateKey - The row's identity beside the Stack.
 * @param kind - Which pass produced it.
 * @param overrides - The judgement this case wants instead of the defaults.
 * @returns The row to store.
 */
function row(
  candidateKey: string,
  kind: StoredVerdictKind,
  overrides: Partial<ContradictionVerdictInput>,
): ContradictionVerdictInput {
  return {
    candidateKey,
    kind,
    claimAId: null,
    claimBId: null,
    rule: "kg.semantic-contradiction",
    classification: "direct_contradiction",
    severityBand: "moderate",
    confidence: 0.9,
    sufficiency: 0.9,
    explanation: "the two assertions cannot both hold",
    becameFinding: false,
    findingId: null,
    ...overrides,
  };
}

/**
 * The population every case reads: five rows covering all three kinds, a NULL judgement and both
 * readings of a NULL anchor.
 *
 * Real numbers are carried in `confidence` and `sufficiency` on purpose: a view that averaged them
 * would have something to average, so the absence of a scalar is a decision and not a coincidence.
 */
const POPULATION: readonly ContradictionVerdictInput[] = [
  row("k1", "edge-pair", { claimAId: "edge-a1", claimBId: "edge-b1", severityBand: "severe" }),
  row("k2", "edge-pair", {
    claimAId: "edge-a2",
    claimBId: "edge-b2",
    classification: "compatible",
    severityBand: "low",
  }),
  row("k3", "edge-pair", { severityBand: "moderate" }),
  // HISTORICAL kind: no current pass produces it since `odd/tasks/node-pass-cull.md` S1, and the
  // view must keep counting stored rows that already carry it and its rule verbatim.
  row("k4", "node-node", {
    rule: "kg.semantic-node-conflict",
    classification: "partial_conflict",
    severityBand: null,
  }),
  row("k5", "node-ontology", {
    rule: "kg.semantic-type-mismatch",
    classification: null,
    severityBand: null,
  }),
];

/**
 * Store verdict rows through the production writer, for one Stack.
 *
 * @param stackId - The Stack the rows belong to.
 * @param verdicts - The rows to store.
 */
async function writeVerdicts(
  stackId: string,
  verdicts: readonly ContradictionVerdictInput[],
): Promise<void> {
  await database().transaction(async (tx) => {
    await persistContradictionVerdicts(tx, stackId, verdicts);
  });
}

/**
 * Ask the tool over the real MCP transport, as an agent reaches it.
 *
 * @param stackId - The Stack the call names.
 * @returns The served view.
 */
async function viewOf(stackId: string): Promise<View> {
  const answer = await callTool(TOOL, { stackId }, { database: database() });
  expect(answer.isError).toBeUndefined();
  return payloadOf(answer) as View;
}

/**
 * Ask the SIBLING reader for the same Stack, so a count here can be checked against rows served
 * there.
 *
 * @param stackId - The Stack the call names.
 * @returns The rows `list_contradiction_verdicts` serves.
 */
async function servedVerdicts(stackId: string): Promise<readonly ServedVerdict[]> {
  const mcp = await connectMcpClient({ database: database() }, "contradiction-veracity");
  try {
    const answer = await mcp.client.callTool({
      name: "list_contradiction_verdicts",
      arguments: { stackId },
    });
    expect(answer.isError).toBeUndefined();
    return payloadOf(answer) as readonly ServedVerdict[];
  } finally {
    await mcp.close();
  }
}

beforeEach(async () => {
  await deleteFixtureRows();
});

afterEach(async () => {
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("the veracity view of a Stack that holds verdicts", () => {
  it("states its population and counts every row by classification, band and rule", async () => {
    const stackId = await createStack();
    await writeVerdicts(stackId, POPULATION);

    const view = await viewOf(stackId);

    // The WHOLE document, against values the five stored rows really carry: the population states
    // the table it read and how many rows it was formed over, and each breakdown names the
    // vocabulary the row holds — the NULL judgement column included, under a named bucket, so the
    // buckets sum to the population instead of silently under-counting it.
    expect(view).toEqual({
      stackId,
      population: { table: "kg_contradiction_verdicts", verdictRowsRead: 5, label: POPULATION_LABEL },
      byClassification: {
        compatible: 1,
        direct_contradiction: 2,
        partial_conflict: 1,
        [UNANSWERED]: 1,
      },
      bySeverityBand: { low: 1, moderate: 1, severe: 1, [UNANSWERED]: 2 },
      byRule: {
        "kg.semantic-contradiction": 3,
        "kg.semantic-node-conflict": 1,
        "kg.semantic-type-mismatch": 1,
      },
      anchors: { nullAnchor: 3, notEdgePair: 2, recordedPair: 2 },
    });
  });

  it("counts the anchorless rows as their own numbers, and they agree with the served rows", async () => {
    const stackId = await createStack();
    await writeVerdicts(stackId, POPULATION);

    const view = await viewOf(stackId);
    const served = await servedVerdicts(stackId);

    // The two anchorless counts were MEASURED from the sibling surface rather than restated here:
    // the anchors are the counts of the `claimAnchor` states that reader serves, so one surface
    // cannot drift from the other.
    const servedPairs = served.filter((each) => each["claimAnchor"] === "claim-pair");
    const servedNotAClaim = served.filter((each) => each["claimAnchor"] === "not-a-claim");

    expect(view.anchors.recordedPair).toBe(servedPairs.length);
    expect(view.anchors.notEdgePair).toBe(servedNotAClaim.length);
    // Literal values, so a bug that swapped the two readings of a NULL anchor fails here.
    expect(view.anchors.notEdgePair).toBe(2);
    expect(view.anchors.nullAnchor).toBe(3);
    // The coverage arithmetic a reader is told to rely on: every row either carries a recorded pair
    // or it does not, and `notEdgePair` is the anchorless-by-design PART of the latter.
    expect(view.anchors.nullAnchor + view.anchors.recordedPair).toBe(view.population.verdictRowsRead);
    expect(view.anchors.notEdgePair).toBeLessThanOrEqual(view.anchors.nullAnchor);
  });
});

describe.skipIf(skipReason !== false)("no scalar travels on the veracity view", () => {
  it("pins the whole key set, and carries neither a confidence nor a sufficiency", async () => {
    const stackId = await createStack();
    await writeVerdicts(stackId, POPULATION);

    const view = await viewOf(stackId);

    // Exact key sets, so an ADDED key is a failure rather than an unnoticed field: an "average
    // confidence" would have to appear in one of these lists first.
    expect(Object.keys(view).sort()).toEqual([
      "anchors",
      "byClassification",
      "byRule",
      "bySeverityBand",
      "population",
      "stackId",
    ]);
    expect(Object.keys(view.population).sort()).toEqual(["label", "table", "verdictRowsRead"]);
    expect(Object.keys(view.anchors).sort()).toEqual(["notEdgePair", "nullAnchor", "recordedPair"]);
    // And the serialised document carries neither word anywhere, which is the same rule stated
    // against the wire rather than against one level of it.
    expect(JSON.stringify(view)).not.toContain("confidence");
    expect(JSON.stringify(view)).not.toContain("sufficiency");
  });
});

describe.skipIf(skipReason !== false)("a Stack with no verdict row is refused, never answered zeroed", () => {
  it("refuses with the named population sentence, and returns no breakdown at all", async () => {
    const stackId = await createStack();

    const answer = await callTool(TOOL, { stackId }, { database: database() });
    const text = textOf(answer);

    expect(answer.isError).toBe(true);
    expect(text).toBe(
      `Error: No contradiction verdict rows were read for Stack '${stackId}' in` +
        " kg_contradiction_verdicts: zero rows read is not zero contradictions.",
    );
    // The zeroed table this rule forbids: none of it is present, so `0` here cannot be read as a
    // measurement somebody took.
    expect(text).not.toContain("byClassification");
    expect(text).not.toContain("verdictRowsRead");
    expect(text).not.toContain(UNANSWERED);
  });

  it("keeps the resolver's own sentence for a Stack nobody holds", async () => {
    const stackId = randomUUID();

    const answer = await callTool(TOOL, { stackId }, { database: database() });

    // An ABSENT Stack is not an unreadable population, and the two refusals stay distinguishable:
    // this is the resolver's `404` sentence, unchanged.
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toBe(`Error: Stack '${stackId}' not found`);
  });
});
