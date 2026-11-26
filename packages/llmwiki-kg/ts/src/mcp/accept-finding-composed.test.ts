/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding-composed.test.ts
 * @description S1's accept half: a composed contradiction is accepted by the id its STORED row
 * carries, and the one `rowAnchored` semantic rule reaches the count its declaration promises.
 *
 * ## Why the id under test comes from `list_contradictions` and not from the report
 *
 * That is the whole claim D3 makes. A report that re-minted the id from a fresh composition could
 * serve an id the table does not hold, and the acceptance would land on a finding nobody stored.
 * So this case names the row's own `findingId` — read from the reader that serves the table — and
 * requires `accept_finding` to record exactly that, which only passes if the composed report kept
 * it. The identical derivation is asserted beside it rather than assumed: `deriveFindingId` over
 * the served finding's own content must answer the same id, so "carried" and "re-derived" are one
 * value and not two that happen to agree.
 *
 * ## Why `kg.semantic-type-mismatch` is the second case
 *
 * `RULE_ANCHORS` declares it `rowAnchored: true` — its subject is an entity NAME that more than one
 * row of a Stack may carry — and until the engine's findings reached an acceptance path that
 * declaration described a branch nothing could enter. The row here is written through the store's
 * own writer (`persistContradictionFindings`), and the case pins the consequence: the answer counts
 * the rows the subject names and says which occurrence the decision covers.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it.
import "../core/extraction-provider-env.js";

import { disableEngine } from "../core/contradiction/contradiction-transport-fixtures.js";
import { createTransactionRunner } from "../db.js";
import { installFetchStub, uninstallFetchStub } from "../core/extraction-harness.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { deriveFindingId } from "../core/lint/finding-id.js";
import type { KgFinding, KgIdentifiedFinding } from "../core/lint/findings.js";
import {
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_SEMANTIC_TYPE_MISMATCH_RULE,
} from "../core/lint/semantic-contradiction.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { database, deleteFixtureRows, skipReason, useDomainPrefix } from "../routes/ingest-harness.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import { anchorOf } from "./accept-finding.js";
import type { Answer } from "./accept-finding-harness.js";
import { compiledStack, servedPayload } from "./composed-contradiction-harness.js";

useDomainPrefix("accept-finding-composed");

/** The name two entity rows of the second case carry: a homonym pair, split by identity key. */
const SHARED_NAME = "Jordan";

/** The evidence reference the written row carries; no case here reads it back. */
const EVIDENCE = "ev1:0000000000000000";

/** One served row, narrowed to the fields these cases read. */
type ServedRow = {
  readonly findingId: string;
  readonly rule: string;
  readonly subject: string;
  readonly status: string;
  readonly runs: number;
};

/** One served finding, exactly the shape the report composes: content plus the id it carries. */
type ServedFinding = KgIdentifiedFinding;

/**
 * One type-mismatch judgement, as the rule would have handed it over.
 *
 * `severity`, `threat` and the band are what a `severe` answer at 0.9 confidence implies, and the
 * subject is the entity NAME — which is exactly what makes this rule the row-anchored one.
 */
const TYPE_MISMATCH = {
  rule: KG_SEMANTIC_TYPE_MISMATCH_RULE,
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "entity",
  subject: SHARED_NAME,
  message: `entity "${SHARED_NAME}" is declared "SYSTEM", which its class declaration contradicts`,
  engine: "semantic",
  assumption: "open-world",
  confidence: 0.9,
  classification: "direct_contradiction",
  severityBand: "severe",
  explanation: "direct_contradiction: left open by the guards; severity band severe",
} as const satisfies KgFinding;

/**
 * The id a row's own content derives, refusing a missing entry so no case reads a `undefined`.
 *
 * @param stackId - The Stack the finding belongs to.
 * @param finding - The finding whose content is hashed.
 * @returns The `kgf:` id.
 */
function idOfFinding(stackId: string, finding: KgFinding | undefined): string {
  if (finding === undefined) throw new Error("the report served no composed contradiction");
  return deriveFindingId(stackId, finding, 0);
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  disableEngine();
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("accept_finding — a composed contradiction", () => {
  it("accepts it by the id its stored row carries, and leaves that row reported", async () => {
    const { stackId } = await compiledStack();
    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const rows = await servedPayload<readonly ServedRow[]>("list_contradictions", stackId);
    const row = rows.find((candidate) => candidate.rule === KG_SEMANTIC_CONTRADICTION_RULE);
    if (row === undefined) throw new Error("the compile persisted no edge contradiction");

    // The carried id IS the one derivation's answer: two surfaces, one id, no second mint.
    const composed = findings.find((finding) => finding.id === row.findingId);
    expect(idOfFinding(stackId, composed)).toBe(row.findingId);

    const mcp = await connectMcpClient({ database: database() }, "accept-composed-accept");
    try {
      const answer = payloadOf(
        await mcp.client.callTool({
          name: "accept_finding",
          arguments: { stackId, findingId: row.findingId },
        }),
      ) as Answer;
      expect(answer.outcome).toBe("accepted");
      expect(answer.findingId).toBe(row.findingId);
      expect(answer.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
    } finally {
      await mcp.close();
    }

    // An acceptance is a DECISION about a finding, never a rewrite of the row it came from.
    const after = (await servedPayload<readonly ServedRow[]>("list_contradictions", stackId)).find(
      (candidate) => candidate.findingId === row.findingId,
    );
    expect(after?.status).toBe("reported");
    expect(after?.runs).toBe(row.runs);
  });
});

describe.skipIf(skipReason !== false)("accept_finding — the row-anchored semantic rule", () => {
  it("counts the rows a type-mismatch subject names, which the declaration promised", async () => {
    await withKgAxisFixture("accept-composed-row-anchored", async (fixture) => {
      await fixture.namedEntities([
        { name: SHARED_NAME, type: "SYSTEM", identityKey: "jordan-one" },
        { name: SHARED_NAME, type: "SYSTEM", identityKey: "jordan-two" },
      ]);
      const finding: ContradictionFindingInput = {
        id: deriveFindingId(fixture.stackId, TYPE_MISMATCH, 0),
        ...TYPE_MISMATCH,
      };
      await createTransactionRunner(fixture.db)((tx) =>
        persistContradictionFindings(tx, fixture.stackId, [finding], EVIDENCE),
      );
      const mcp = await connectMcpClient({ database: fixture.db }, "accept-composed-row");
      try {
        const answer = payloadOf(
          await mcp.client.callTool({
            name: "accept_finding",
            arguments: { stackId: fixture.stackId, findingId: finding.id },
          }),
        ) as Answer;

        expect(anchorOf(KG_SEMANTIC_TYPE_MISMATCH_RULE)?.rowAnchored).toBe(true);
        expect(answer.outcome).toBe("accepted");
        expect(answer.message).toContain(
          "which 2 rows of this Stack carry; this acceptance covers only the occurrence",
        );
      } finally {
        await mcp.close();
      }
    });
  });
});
