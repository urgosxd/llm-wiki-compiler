/**
 * @file packages/llmwiki-kg/ts/src/mcp/findings-compose-contradictions.test.ts
 * @description S1: the lint surfaces reach the engine's output by COMPOSING what the compile
 * persisted, so `list_findings` and `lint_kg` carry a judged contradiction without placing a single
 * billed call of their own.
 *
 * ## Why the compile is DRIVEN and the read is COUNTED
 *
 * The row under test is the one a real `POST .../compile` persisted (engine on, extraction answer
 * scripted), because a hand-inserted row would only prove the composer can read what this file
 * wrote. The other half is the cost: `enableEngineTransport` records every System One URL the
 * process issues, so "the read path bills nothing" is the length of that list before and after the
 * call — measured, not asserted from a comment.
 *
 * ## Why the composition is a SIBLING of `lintKgStack` and not a call inside it
 *
 * `lintKgStack` answers `[Database, string]` and every ingest read runs it: `verdict-gate.ts` folds
 * its verdict, `accept_finding` recomputes its report and `findings-on-transaction.ts` serves it to
 * the wiki dimension. Running the ENGINE there would bill each of those, and a finding whose
 * existence depends on a fresh model answer would stop being accept-by-id stable. Reading the
 * STORED rows costs one `select` and bills nothing, which is what these cases observe.
 *
 * ## Why `list_contradictions` is read beside `list_findings`
 *
 * They are two surfaces over one row: the reader serves the store's columns and the lint serves a
 * finding composed from them. If the two disagreed about the rule, threat, tier, class, subject,
 * message or the judgement, a client would hold two answers to one question — so the last case
 * compares the shared fields, which is the only statement that rules out drift.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it.
import "../core/extraction-provider-env.js";

import { disableEngine } from "../core/contradiction/contradiction-transport-fixtures.js";
import { installFetchStub, uninstallFetchStub } from "../core/extraction-harness.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../core/lint/semantic-contradiction.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import {
  createStack,
  database,
  deleteFixtureRows,
  skipReason,
  useDomainPrefix,
} from "../routes/ingest-harness.js";
import { compiledStack, servedPayload } from "./composed-contradiction-harness.js";

useDomainPrefix("findings-compose-contradictions");

/**
 * One served finding, narrowed to the fields these cases read.
 *
 * An ALIAS rather than an interface, because the comparison case reads it as a record.
 */
type ServedFinding = {
  readonly id: string;
  readonly rule: string;
  readonly threat: string;
  readonly tier: string;
  readonly class: string;
  readonly subject: string;
  readonly message: string;
  readonly confidence: number | null;
  readonly classification: string | null;
  readonly severityBand: string | null;
  readonly explanation: string | null;
};

/** The `lint_kg` payload, as far as a case here reads it. */
type Report = {
  readonly findings: readonly ServedFinding[];
  readonly verdict: { readonly decision: string };
};

/** One row the contradiction reader serves. */
type ServedRow = ServedFinding & {
  readonly findingId: string;
  readonly status: string;
  readonly runs: number;
};

/** The fields BOTH surfaces carry for one row, so the comparison is the overlap and not a guess. */
const SHARED_FIELDS = [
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
] as const;

/**
 * The shared fields of one served finding or row.
 *
 * @param source - The finding or the row.
 * @returns Those fields, in {@link SHARED_FIELDS}'s order.
 */
function sharedFieldsOf(source: ServedFinding): Record<string, unknown> {
  return Object.fromEntries(SHARED_FIELDS.map((field) => [field, source[field]]));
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

describe.skipIf(skipReason !== false)("the lint surfaces compose what the compile persisted", () => {
  it("serves the contradiction through list_findings, from its row, with no model call", async () => {
    const { stackId, engineCalls } = await compiledStack();
    const billed = engineCalls.length;

    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const composed = findings.find((finding) => finding.rule === KG_SEMANTIC_CONTRADICTION_RULE);

    // The recorder is not vacuous: the compile that produced the row was billed.
    expect(billed).toBeGreaterThan(0);
    // And the read billed nothing: composition reads stored columns, it does not judge again.
    expect(engineCalls).toHaveLength(billed);
    expect(composed?.threat).toBe("HIGH");
    expect(composed?.tier).toBe("provider-judgement");
    expect(composed?.class).toBe("relationship");
    expect(composed?.confidence).toBe(0.9);
  });

  it("serves it through lint_kg too, where the decided verdict is review", async () => {
    const { stackId } = await compiledStack();

    const report = await servedPayload<Report>("lint_kg", stackId);
    const composed = report.findings.find(
      (finding) => finding.rule === KG_SEMANTIC_CONTRADICTION_RULE,
    );

    expect(composed?.tier).toBe("provider-judgement");
    expect(composed?.threat).toBe("HIGH");
    // The verdict is the DECISION the report's own findings reach, and since
    // `odd/tasks/high-blocks-and-quarantine.md` S1 a `HIGH` blocks whatever its provenance: a grave
    // judgement a human still has to answer reads `review` here. What it does not do is refuse the
    // compile that made it — that 409 is the gate's, over the deterministic findings alone, and the
    // compile above committed its rows.
    expect(report.verdict.decision).toBe("review");
  });
});

describe.skipIf(skipReason !== false)("a Stack whose assessment stored nothing", () => {
  it("composes nothing, and serves the report the rules alone compose", async () => {
    const stackId = await createStack();

    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const report = await servedPayload<Report>("lint_kg", stackId);
    const aggregate = await lintKgStack(database(), stackId);

    expect(findings).toEqual(aggregate.findings);
    expect(report).toEqual(JSON.parse(JSON.stringify(aggregate)) as Report);
  });
});

describe.skipIf(skipReason !== false)("one stored row, two surfaces", () => {
  it("serves it identically through list_findings and list_contradictions", async () => {
    const { stackId } = await compiledStack();

    const findings = await servedPayload<readonly ServedFinding[]>("list_findings", stackId);
    const rows = await servedPayload<readonly ServedRow[]>("list_contradictions", stackId);
    const composed = findings.find((finding) => finding.rule === KG_SEMANTIC_CONTRADICTION_RULE);
    const row = rows.find((candidate) => candidate.rule === KG_SEMANTIC_CONTRADICTION_RULE);
    if (composed === undefined || row === undefined) {
      throw new Error(`the compile persisted no edge row (served ${String(rows.length)})`);
    }

    expect(sharedFieldsOf(composed)).toEqual(sharedFieldsOf(row));
    expect(composed.id).toBe(row.findingId);
  });
});
