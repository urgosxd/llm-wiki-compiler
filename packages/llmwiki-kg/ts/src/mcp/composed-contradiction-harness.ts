/**
 * @file packages/llmwiki-kg/ts/src/mcp/composed-contradiction-harness.ts
 * @description The one compile drive and the one MCP reader the suites about COMPOSED contradiction
 * findings share: `findings-compose-contradictions.test.ts` and `accept-finding-composed.test.ts`.
 *
 * ## Why this module exists
 *
 * Both suites need the same three things — a Stack whose compile persisted an engine finding, a
 * tool call over the real MCP transport, and the recorder that says what the compile was billed —
 * and each declared its own copy of them. The clone detector counted the copies, and a copy per
 * file is exactly the drift `accept-finding-harness.ts` was created to stop: a compile drive fixed
 * in one file would leave the other proving its claim over a Stack that no longer holds a row.
 *
 * ## What is shared, and what stays with each suite
 *
 * Only the fixture and the two readers. Every assertion, every pinned sentence and the direction
 * each case reads stay in the suite that owns them: this module writes rows through the product's
 * own routes, and asserts nothing.
 *
 * ## Why the compile is DRIVEN
 *
 * A hand-inserted row would prove the composer can read what a test wrote. The row these suites
 * are about is the one `POST .../compile` persisted with the engine on and the extraction answer
 * scripted, so what a case observes is what an operator's deployment would produce.
 *
 * ## Why the compile names `open`
 *
 * The Stack declares NO ontology, so an absent `ontology_contract` resolves to `strict` and would
 * drop the fixture's free-form types (`servicio`, `norma`, `cita`). These suites are about the
 * composed contradiction finding, not the conditional default, so the compile names the open
 * contract through the shared {@link OPEN_QUERY}.
 */
import request from "supertest";
import { expect } from "vitest";

import { enableEngineTransport } from "../core/contradiction/contradiction-transport-fixtures.js";
import type { FixtureExtraction } from "../core/contradiction/contradiction-test-fixtures.js";
import { setToolResponse } from "../core/extraction-harness.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { buildApp } from "../routes/ingest/compile-verdict-refusal-fixtures.js";
import { OPEN_QUERY } from "../routes/ingest/ingest-compile-helpers.js";
import {
  compileUrl,
  createDocument,
  createStack,
  database,
  ingestUrl,
} from "../routes/ingest-harness.js";

/** The prose every case here ingests; the rows come from the answer, not from this. */
const DOCUMENT_BODY =
  "El manual cita la política de retención y también la política de borrado.";

/** What the compile drive answers: the Stack its rows landed on, and what it was billed. */
export interface CompiledStack {
  /** The Stack that now holds the persisted contradiction rows. */
  readonly stackId: string;
  /**
   * The System One URLs the process issued, in call order.
   *
   * Returned rather than read afterwards, because the point two cases make is a COUNT: the read
   * path must leave this list exactly as the compile left it.
   */
  readonly engineCalls: string[];
}

/**
 * The answer whose diff holds the edge pair: one subject asserting one predicate of two objects.
 *
 * `servicio` and `norma` are deliberately absent from the Stack's catalog, so no `node-ontology`
 * pair forms, and the `node-node` family was removed (`odd/tasks/node-pass-cull.md` S1), so the
 * pass bills only the edge pair.
 *
 * @returns The extraction answer, with both edges in a fixed order.
 */
function collidingAnswer(): FixtureExtraction {
  return {
    triplets: [
      {
        subject: { type: "servicio", name: "manual" },
        relation: { type: "cita" },
        object: { type: "norma", name: "política de retención" },
      },
      {
        subject: { type: "servicio", name: "manual" },
        relation: { type: "cita" },
        object: { type: "norma", name: "política de borrado" },
      },
    ],
    entities: [],
  };
}

/**
 * Ingest and compile one document with the engine on, so the table holds the compile's own rows.
 *
 * @returns The Stack the rows landed on, and the recorder the compile itself filled.
 */
export async function compiledStack(): Promise<CompiledStack> {
  const app = buildApp();
  const extraction = collidingAnswer();
  const stackId = await createStack();
  const documentId = await createDocument(stackId, DOCUMENT_BODY);
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  const engineCalls = enableEngineTransport();
  setToolResponse([extraction]);
  // The compile REFUSES a grave judgement (`409 compile_withheld_by_contradiction`) and stores
  // every row of it, so the rows below exist either way; what this helper needs is the rows.
  const compiled = await request(app).post(compileUrl(stackId, documentId, OPEN_QUERY));
  expect([200, 409]).toContain(compiled.status);
  return { stackId, engineCalls };
}

/**
 * Ask one tool, over the real MCP transport, what one Stack holds.
 *
 * A connected client rather than a direct `callTool` on the handler: a tool missing from
 * `tools/list` would still answer a direct call, so one call here proves the registry entry, the
 * dispatch arm and the payload together.
 *
 * @param tool - The tool's registry name.
 * @param stackId - The Stack the call names.
 * @returns The served payload, decoded from its text block.
 */
export async function servedPayload<T>(tool: string, stackId: string): Promise<T> {
  const mcp = await connectMcpClient({ database: database() }, `compose-${tool}`);
  try {
    const answer = await mcp.client.callTool({ name: tool, arguments: { stackId } });
    if (answer.isError !== undefined) throw new Error(`${tool} refused: ${String(answer.isError)}`);
    return payloadOf(answer) as T;
  } finally {
    await mcp.close();
  }
}
