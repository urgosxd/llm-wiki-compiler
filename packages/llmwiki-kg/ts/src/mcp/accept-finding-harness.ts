/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding-harness.ts
 * @description The two payload shapes and the one report reader the `accept_finding` suites share:
 * `accept-finding.test.ts` (one Stack whose findings cover six rules) and
 * `accept-finding-ambiguous.test.ts` (one name that two rows of a Stack carry).
 *
 * ## Why this module exists
 *
 * Both suites drive the SAME two MCP surfaces — `lint_kg` for the live report and `accept_finding`
 * for the decision — and each file declared its own copy of `ServedFinding`, `Report`, `Answer` and
 * `reportOf`. The clone detector counted 36 duplicated lines across the pair
 * (`accept-finding-ambiguous.test.ts:59-86` against `accept-finding.test.ts:102-137`), and a copy
 * per file is a place where the surface a case reads can drift from the surface the other case
 * reads: a payload key renamed in one copy would leave the other asserting a shape the tool no
 * longer serves, and both copies would still pass against their own claim.
 *
 * ## What is shared, and what stays with each suite
 *
 * Only the SHAPES and the reader. Every fixture row, every pinned sentence and every assertion
 * stays in the suite that owns it, because what those cases assert is the answer the tool gives and
 * not the scaffolding they both need to ask for it.
 *
 * ## Why the shapes are narrowed rather than the whole served payload
 *
 * Each suite reads a handful of fields of a much larger answer. Narrowing to the fields a case
 * actually reads is deliberate: it pins the surface an agent calls, not the incidental breadth of
 * the payload, so a field neither suite reads cannot break them by changing.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { payloadOf } from "../mcp-harness.js";

/** One served finding, narrowed to the fields these two suites read. */
export interface ServedFinding {
  readonly rule: string;
  readonly subject: string;
  readonly id: string;
}

/** The `lint_kg` payload as these two suites read it. */
export interface Report {
  readonly findings: readonly ServedFinding[];
}

/** The answer the tool gives, as these two suites read it — a refusal or an acceptance, one shape. */
export interface Answer {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/**
 * Read one Stack's `lint_kg` report through the surface an agent uses.
 *
 * The reader is shared because both suites take their finding ids from a LIVE report and never from
 * a constant: an id written out by hand would be a claim no reader can check, and it would keep
 * passing after `deriveFindingId` changed. One reader also keeps both suites agreeing that
 * `lint_kg` and `accept_finding` share ONE derivation of the id instead of two.
 *
 * @param client - The connected MCP client, usually the one `connectMcpClient` returned.
 * @param stackId - The Stack whose live findings are read.
 */
export async function reportOf(client: Client, stackId: string): Promise<Report> {
  return payloadOf(await client.callTool({ name: "lint_kg", arguments: { stackId } })) as Report;
}
