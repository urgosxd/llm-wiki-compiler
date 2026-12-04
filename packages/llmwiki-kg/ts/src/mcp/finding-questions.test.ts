/**
 * @file packages/llmwiki-kg/ts/src/mcp/finding-questions.test.ts
 * @description R1-R6: the published finding carries the questions a human owes and the token that
 * answers them, additively and optionally, and both survive serialisation.
 *
 * ## Why the assertions read the SERVED payload and not the composed object
 *
 * The surface under test is what a client receives: `list_findings` answers
 * `JSON.stringify(findings)`, and an optional member that a serializer injected as `undefined` or as
 * `[]` would be invisible to a test that inspected the object in process. So every case reads the
 * decoded payload of the real MCP transport — the same three tools a panel calls — and asserts by
 * KEY PRESENCE, never by truthiness: `absent` and `[]` are two different answers here (R4) and a
 * falsy check cannot tell them apart.
 *
 * ## Why the absent case is a second tool call and not a fixture
 *
 * `lintKgStack` is the deterministic read the ingest gate consumes, and it is the RAW composition:
 * no contradiction has been paired with a question there, so the key must be missing from that
 * surface. A test that deleted the member by hand would prove nothing about a reachable path.
 *
 * The Stack is compiled once for the whole suite because every case only READS it; the MEDIUM row
 * is written once through the store's own writer so `[]` has the same provenance as the `HIGH`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it.
import "../core/extraction-provider-env.js";

import { disableEngine } from "../core/contradiction/contradiction-transport-fixtures.js";
import { createTransactionRunner } from "../db.js";
import { installFetchStub, uninstallFetchStub } from "../core/extraction-harness.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../core/lint/semantic-contradiction.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { database, deleteFixtureRows, skipReason } from "../routes/ingest-harness.js";
import { compiledStack, servedPayload } from "./composed-contradiction-harness.js";

/** One published finding, as a CLIENT reads it: the members these cases assert about. */
type ServedFinding = {
  readonly id: string;
  readonly rule: string;
  readonly threat?: string;
  readonly class?: string;
  readonly subject?: string;
  readonly message?: string;
  readonly engine?: string;
  readonly assumption?: string;
  readonly questions?: readonly { readonly findingId: string; readonly text: string }[];
  readonly token?: string;
};

/** One quarantine block, as `list_contradiction_blocks` serves it. */
type ServedBlock = { readonly token: string; readonly findingId: string; readonly status: string };

/** The evidence reference the MEDIUM row carries; no case here reads it back. */
const EVIDENCE = "ev1:0000000000000000";

/** The Stack every case reads, compiled once with the engine on. */
let stackId = "";

/** The `kgf:` id of the MEDIUM row written beside the compile's own `HIGH`. */
let mediumId = "";

/**
 * One judgeable MEDIUM contradiction, as the engine would have handed it over.
 *
 * `MEDIUM` is the point: the engine answers `HIGH` or `MEDIUM`, so this is the row class a page
 * lists without asking anything, and the producer has therefore DECIDED about its questions.
 */
const MEDIUM: ContradictionFindingInput = {
  id: "",
  rule: KG_SEMANTIC_CONTRADICTION_RULE,
  severity: "warning",
  threat: "MEDIUM",
  tier: "provider-judgement",
  class: "relationship",
  subject: "medio:medio-objeto",
  message: '"medio" CITA "medio-objeto" is a moderate disagreement nothing blocks on',
  confidence: 0.4,
  classification: "direct_contradiction",
  severityBand: "moderate",
};

/**
 * Write the MEDIUM row through the store's own writer, so it reaches the composer as stored data.
 *
 * @param stack - The Stack to write it into.
 * @param id - The `kgf:` id the row is stored under.
 */
async function writeMediumRow(stack: string, id: string): Promise<void> {
  const finding: ContradictionFindingInput = { ...MEDIUM, id };
  await createTransactionRunner(database())((tx) =>
    persistContradictionFindings(tx, stack, [finding], EVIDENCE),
  );
}

/**
 * The one composed `HIGH` the compile persisted, refusing a missing row instead of reading one.
 *
 * Selected by EXCLUSION of the MEDIUM row this suite writes: both carry the same rule, and the
 * stored read's own order is not a contract these cases may depend on.
 *
 * @param findings - The served payload of `list_findings`.
 * @returns That finding.
 */
function highOf(findings: readonly ServedFinding[]): ServedFinding {
  const high = findings.find(
    (finding) => finding.rule === KG_SEMANTIC_CONTRADICTION_RULE && finding.id !== mediumId,
  );
  if (high === undefined) throw new Error(`the surface served no composed row: ${String(findings.length)}`);
  return high;
}

/**
 * The served finding a case names, refusing an absent one for the same reason as {@link highOf}.
 *
 * @param findings - The served payload of `list_findings`.
 * @param id - The `kgf:` id the case is about.
 * @returns That finding.
 */
function findingOf(findings: readonly ServedFinding[], id: string): ServedFinding {
  const found = findings.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no served finding carries ${id}`);
  return found;
}

beforeAll(async () => {
  await deleteFixtureRows();
  installFetchStub();
  ({ stackId } = await compiledStack());
  mediumId = `kgf:${"0".repeat(16)}`;
  await writeMediumRow(stackId, mediumId);
});

afterAll(async () => {
  disableEngine();
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("a published finding states the questions a human owes", () => {
  it("R1 publishes a non-empty question list on the HIGH row, each naming the finding", async () => {
    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const high = highOf(findings);

    expect(high.threat).toBe("HIGH");
    expect(Array.isArray(high.questions)).toBe(true);
    const questions = high.questions;
    if (questions === undefined) throw new Error("the HIGH row published no questions key");
    expect(questions.length).toBeGreaterThan(0);
    for (const question of questions) {
      expect(question.findingId).toBe(high.id);
      expect(question.findingId.startsWith("kgf:")).toBe(true);
      expect(question.text.trim().length).toBeGreaterThan(0);
    }
  });
});

describe.skipIf(skipReason !== false)("absent and empty are two different answers", () => {
  it("R3 pins the empty list on a non-HIGH row, which asks nothing", async () => {
    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const medium = findingOf(findings, mediumId);

    expect(medium.threat).toBe("MEDIUM");
    expect("questions" in medium).toBe(true);
    expect(medium.questions).toEqual([]);
  });

  it("R4 keeps ABSENT and EMPTY two different answers on the public surfaces", async () => {
    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const rulesFinding = findings.find((finding) => finding.rule !== KG_SEMANTIC_CONTRADICTION_RULE);
    if (rulesFinding === undefined) throw new Error("the stack's rules produced no finding");
    // ABSENT through the SERIALIZER: a rule's answer pairs no question, and no key appears for one.
    expect("questions" in rulesFinding).toBe(false);
    expect(rulesFinding.questions).toBeUndefined();
    // The RAW composition answers the same, so the key is not invented on the way out to a client.
    const raw = await lintKgStack(database(), stackId);
    expect(raw.findings.length).toBeGreaterThan(0);
    expect(raw.findings.every((finding) => finding.questions === undefined)).toBe(true);

    const medium = findingOf(findings, mediumId);
    // EMPTY: the producer DECIDED, and the answer is that nothing is asked.
    expect("questions" in medium).toBe(true);
    expect(medium.questions).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("the token that answers a published finding", () => {
  it("R2 publishes the run token on the row, equal to the block the run left open", async () => {
    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const high = highOf(findings);
    const blocks = await servedPayload<readonly ServedBlock[]>("list_contradiction_blocks", stackId);
    const block = blocks.find((candidate) => candidate.findingId === high.id);

    expect(block?.status).toBe("open");
    expect(high.token).toBeDefined();
    expect(high.token).toBe(block?.token);
    expect(high.token).toMatch(/^res_[0-9a-f]{32}$/);
  });
});

describe.skipIf(skipReason !== false)("the identity and the shape a consumer already reads", () => {
  it("R5 hands out one id per finding across two separate runs", async () => {
    const first = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const second = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const firstHigh = highOf(first);
    const secondHigh = highOf(second);

    expect(first.map((finding) => finding.id)).toEqual(second.map((finding) => finding.id));
    expect(secondHigh.id).toBe(firstHigh.id);
    expect(secondHigh.questions?.[0]?.findingId).toBe(firstHigh.questions?.[0]?.findingId);
    expect(secondHigh.token).toBe(firstHigh.token);
  });

  it("R6 leaves the payload an existing consumer already accepts unchanged", async () => {
    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const high = highOf(findings);

    expect(high.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
    expect(high.class).toBe("relationship");
    expect(high.engine).toBe("semantic");
    expect(high.assumption).toBe("open-world");

    const mcp = await connectMcpClient({ database: database() }, "finding-questions-accept");
    try {
      const answer = payloadOf(
        await mcp.client.callTool({
          name: "accept_finding",
          arguments: { stackId, findingId: high.id },
        }),
      ) as { outcome: string; findingId: string };
      expect(answer.outcome).toBe("accepted");
      expect(answer.findingId).toBe(high.id);
    } finally {
      await mcp.close();
    }
  });
});
