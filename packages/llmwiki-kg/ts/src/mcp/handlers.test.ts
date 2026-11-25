/**
 * @file packages/llmwiki-kg/ts/src/mcp/handlers.test.ts
 * @description The KG refusal surface `handlers.ts` owns, locked through the dispatch entry point a
 * client actually reaches: `callTool` in `mcp/dispatch.ts`, the function `createMcpServer` binds to
 * `CallToolRequestSchema`.
 *
 * ## What is locked here
 *
 * Three answers, one case each, all of them a client can observe on the wire:
 *
 * 1. A call that names no Stack is refused with `MISSING_STACK_ERROR` (`handlers.ts:59`), and no
 *    request is issued.
 * 2. A well-formed Stack id nothing answers for is refused with the resolver's own 404 sentence
 *    (`core/stack_resolver.ts:255`), rendered by the tool that owns it (`mcp/graph-health.ts:67`).
 * 3. A valid named Stack is accepted and forwarded unchanged — the positive control, because a
 *    tool that refused everything would pass the two cases above.
 *
 * ## Why these bytes need a test at all
 *
 * An error string is the one output no type checker protects. A reword keeps every call compiling,
 * every type green and every route suite passing while a client's error handling quietly stops
 * matching reality. So every case here compares the dispatched text with `toBe` — exact equality.
 * Never `toContain`, never a snapshot of the envelope around it: a wrapper that reformatted the
 * text is exactly the drift being caught.
 *
 * ## Why the cases go through `callTool` instead of the exported handlers
 *
 * The handlers are exported and a test could call them directly, but a case written that way would
 * keep passing if dispatch stopped routing to them, or routed an argument shape they no longer
 * accept. Dispatch is the public surface, so the argument-record → handler → Stack-authority
 * translation is part of what is pinned: no `stackId`, an id nothing answers for, and a valid one
 * that must reach the wire unchanged.
 *
 * ## Why the missing-Stack text is written out here instead of imported
 *
 * `MISSING_STACK_ERROR` is module-private in `handlers.ts` — the wording is stated once there, it
 * is not an export — and this file is test-only, so exporting it is not available. The literal is
 * therefore declared once as {@link MISSING_STACK_TEXT} and the assertion right after it states the
 * bytes again as an absolute, so the case fails from EITHER side of a future reword: the production
 * text or this file's copy.
 */
import { describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import {
  BASE_URL,
  EXPECTED_ENTS_EMPTY,
  ORACLE_ENTITIES_EMPTY_BODY,
  recordingFetch,
  textOf,
} from "../mcp-harness.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import { withClient } from "../testing/per-run-database.js";
import { callTool } from "./dispatch.js";

/**
 * The refusal every graph tool answers when the call names no Stack.
 *
 * A copy of `handlers.ts:59`, which is module-private: see the file header for why the bytes are
 * restated here rather than imported.
 */
const MISSING_STACK_TEXT = "Error: 'stackId' must be provided.";

/** A well-formed Stack id this file never asks a database about. */
const NAMED_STACK = "20efd96a-f6e1-4994-8812-65113f8db4db";

/** A well-formed Stack id no fixture ever creates, so a lookup answers nothing. */
const UNKNOWN_STACK = "3f1a6c2e-8a1b-4c5d-9e7f-0a1b2c3d4e5f";

describe("handlers — a call that names no Stack is refused", () => {
  it("answers the missing-Stack sentence, byte for byte, and issues no request", async () => {
    // The stub would happily answer 200, so a refusal here cannot be the transport's doing; and
    // `requests` is read afterwards because "refused" has to include "asked nobody anything".
    const { fetchImpl, requests } = recordingFetch({
      status: 200,
      body: ORACLE_ENTITIES_EMPTY_BODY,
    });

    const answer = await callTool(
      "query_stack",
      { query: "how are refunds handled?" },
      { fetchImpl, baseUrl: BASE_URL },
    );

    expect(textOf(answer)).toBe(MISSING_STACK_TEXT);
    // The absolute, so this file's own copy cannot drift silently either.
    expect(MISSING_STACK_TEXT).toBe("Error: 'stackId' must be provided.");
    expect(answer.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe("handlers — a Stack id nothing answers for is refused", () => {
  it("answers the resolver's 404 sentence, naming the id the call gave", async () => {
    // The read goes through a real per-run database, because this refusal is not built here: the
    // tool hands the validated id to `resolveStackAuthority`, and the sentence is the resolver's.
    const answer = await withClient(freshDatabaseUrl(), async (client) =>
      callTool("graph_health", { stackId: UNKNOWN_STACK }, { database: createDatabase(client) }),
    );

    expect(textOf(answer)).toBe(`Error: Stack '${UNKNOWN_STACK}' not found`);
    expect(answer.isError).toBe(true);
  });
});

describe("handlers — a valid named Stack is accepted", () => {
  it("forwards the id it was given onto the wire instead of refusing the call", async () => {
    // The positive control for the two refusals above: a tool that refused everything would pass
    // both of them, so the accepted path is asserted on the request it produced.
    const { fetchImpl, requests } = recordingFetch({
      status: 200,
      body: ORACLE_ENTITIES_EMPTY_BODY,
    });

    const answer = await callTool(
      "get_entities",
      { stackId: NAMED_STACK },
      { fetchImpl, baseUrl: BASE_URL },
    );

    expect(answer.isError).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      `${BASE_URL}/aks/v1/entities?min_confidence=0.0&limit=100&stackId=${NAMED_STACK}`,
    );
    expect(textOf(answer)).toBe(EXPECTED_ENTS_EMPTY);
  });
});
