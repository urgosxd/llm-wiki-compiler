/**
 * @file packages/llmwiki-kg/ts/src/mcp/link-candidates.test.ts
 * @description `list_link_candidates` — the read-only MCP transport for one Stack's proposed page
 * links, and the four properties a client depends on.
 *
 * ## What is pinned, and why each half is pinned through the client
 *
 * The tool is ADVERTISED (a tool the registry omits is one no agent can pick), a well-formed call
 * answers the same records `detectLinkCandidates` produces and is not an error, a Stack whose
 * evidence supports no link answers an EMPTY LIST rather than a refusal, and an absent or malformed
 * `stackId` is refused with the shared wording before any read can run. Every case drives the SDK's
 * own client over the in-memory transport, so the inventory and the dispatch are both exercised the
 * way an agent reaches them.
 *
 * ## Why the answer is compared against the detector, not written out by hand
 *
 * The claim is sameness: this tool and `GET /aks/v1/link-candidates/:stackId` answer ONE
 * implementation's output, so a hand-written expectation would pin a copy of a candidate's fields
 * and keep passing after the generator changed. The fixture's candidates are therefore read twice —
 * through the detector and through the tool — and the two lists are compared. The concrete pins
 * beside that comparison (`pageSlug`, `score`, `chunkRef`) exist so a change of shape is not hidden
 * by two windows moving together.
 *
 * ## Why the refusal cases inject NO database
 *
 * The refusal must precede the read, and the one way to prove that from outside is to give the tool
 * nothing to read with: with no handle injected the read falls back to the package pool, so a green
 * refusal is a refusal that returned first.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { detectLinkCandidates } from "../core/link-candidates/detect.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { entityRef } from "../routes/ingest/candidates.js";
import { idOf, withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { MCP_TOOLS } from "./tools.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "list-link-candidates-test-client";

/** The refusal every graph tool gives a call that names no Stack, byte for byte. */
const MISSING_STACK_TEXT = "Error: 'stackId' must be provided.";

/** The two entities the populated fixture creates, each of which caches a page under its name. */
const NAMES = ["Ada Lovelace", "Analytical Engine"] as const;

/** What one case is handed: the connected client, the Stack it addresses, and the fixture behind it. */
interface ToolCase {
  readonly client: Client;
  readonly stackId: string;
  readonly fixture: KgAxisFixture;
}

/** The tool definition the registry advertises, or `undefined` when it advertises none. */
function advertised() {
  return MCP_TOOLS.find((tool) => tool.name === "list_link_candidates");
}

/** Whether an answer was flagged as an error; the protocol omits the field for a success. */
function flaggedError(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

/** A connected client over one fixture Stack, closed when the case ends. */
async function withTool<T>(slug: string, body: (toolCase: ToolCase) => Promise<T>): Promise<T> {
  return await withKgAxisFixture(slug, async (fixture) => {
    const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
    try {
      return await body({ client: mcp.client, stackId: fixture.stackId, fixture });
    } finally {
      await mcp.close();
    }
  });
}

/**
 * Store the two-entity population: a cached page per entity and one mention of each in chunk 0.
 *
 * The document, the entities and their identity keys come from the shared fixture, so this writes
 * only the two rows that fixture has no builder for — the page cache and the evidence span.
 */
async function seedPair({ stackId, fixture }: ToolCase, documentId: string): Promise<void> {
  const ids = await fixture.namedEntities(
    NAMES.map((name) => ({ name, identityKey: name.toLowerCase() })),
  );
  for (const name of NAMES) {
    await fixture.client`
      insert into entity_pages (entity_id, stack_id, entity_name, markdown, graph_version)
      values (${idOf(ids, name)}, ${stackId}, ${name}, ${`# ${name}`}, 'gv-1')`;
    await fixture.client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${stackId}, 'entity', ${entityRef(documentId, name.toLowerCase())}, ${documentId},
              0, ${name})`;
  }
}

describe("list_link_candidates is advertised", () => {
  it("registers the tool with a required stackId", () => {
    const tool = advertised();
    expect(tool, "MCP_TOOLS advertises no list_link_candidates").toBeDefined();
    expect(tool?.inputSchema.required).toEqual(["stackId"]);
  });
});

describe("list_link_candidates answers the candidates the route's detector produces", () => {
  it("serves the same records, and is not an error", async () => {
    const measured = await withTool("mcp-link-candidates-pair", async (toolCase) => {
      const documentId = await toolCase.fixture.document();
      await seedPair(toolCase, documentId);
      return {
        answer: await toolCase.client.callTool({
          name: "list_link_candidates",
          arguments: { stackId: toolCase.stackId },
        }),
        composed: await detectLinkCandidates(toolCase.fixture.db, toolCase.stackId),
        documentId,
      };
    });

    expect(flaggedError(measured.answer)).toBe(false);
    expect(payloadOf(measured.answer)).toEqual(JSON.parse(JSON.stringify(measured.composed)));
    // The shape a client reads, pinned beside the sameness assertion above.
    expect(measured.composed.map((candidate) => candidate.pageSlug)).toEqual([...NAMES]);
    expect(measured.composed[0]?.score).toBe(0.35);
    expect(measured.composed[0]?.chunkRef).toBe(`${measured.documentId}:0`);
  });
});

describe("list_link_candidates — an empty Stack", () => {
  it("answers an empty list, not a refusal, for a Stack whose evidence supports no link", async () => {
    await withTool("mcp-link-candidates-empty", async ({ client, stackId }) => {
      const answer = await client.callTool({ name: "list_link_candidates", arguments: { stackId } });
      expect(flaggedError(answer)).toBe(false);
      expect(payloadOf(answer)).toEqual([]);
    });
  });
});

describe("list_link_candidates — the Stack is the argument and never a default", () => {
  it("refuses a call that names no Stack, and reads nothing", async () => {
    const mcp = await connectMcpClient({}, CLIENT_NAME);
    try {
      const answer = await mcp.client.callTool({ name: "list_link_candidates", arguments: {} });
      expect(flaggedError(answer)).toBe(true);
      expect(textOf(answer)).toBe(MISSING_STACK_TEXT);
    } finally {
      await mcp.close();
    }
  });

  it("refuses a malformed stackId in the shared wording, before any read", async () => {
    const mcp = await connectMcpClient({}, CLIENT_NAME);
    try {
      const answer = await mcp.client.callTool({
        name: "list_link_candidates",
        arguments: { stackId: "not-a-uuid" },
      });
      expect(flaggedError(answer)).toBe(true);
      expect(textOf(answer)).toBe(
        "Error: 'not-a-uuid' is not a Stack id. Stack ids are UUIDs — call list_stacks to see " +
          "the ones this endpoint can reach.",
      );
    } finally {
      await mcp.close();
    }
  });
});
