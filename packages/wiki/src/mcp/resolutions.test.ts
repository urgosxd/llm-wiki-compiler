/**
 * @file packages/wiki/src/mcp/resolutions.test.ts
 * @description T7b of `odd/tasks/lint-resolution-store.md` (S2, S3, S4): a blocked ingest is
 * answerable over MCP, and the caller can READ the token it was given.
 *
 * ## Why these cases drive registered tools instead of the domain actions
 *
 * The domain actions are T7a's, and they are already pinned where they live. What this file has to
 * prove is the SURFACE: that a client which only speaks MCP can list a waiting decision, take it,
 * and — the requirement that is easy to lose — read the token out of a BLOCKED ingest instead of
 * receiving an SDK-stringified error it cannot act on. So every case builds the real wiki tool set
 * over the fixture's temp workspace and invokes the handler a client's `tools/call` would reach.
 *
 * ## Why the Stack is a real one
 *
 * `justify` publishes the held artifact, and publishing happens through the wiki dimension's own
 * row writes and its `sources/<slug>.md` projection. A mock there would prove nothing about the
 * tool: it would assert that a mock was called. The Stack is provisioned by the shared harness, so
 * "the wiki was committed" is a file on disk and "the acceptance was recorded" is a record the store
 * itself reads back.
 *
 * ## Why the blocked ingest is INJECTED at the service seam
 *
 * A production rule DOES declare `HIGH` today — `kg.relationship-cycle` in
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` via `lintKgStack`, and a finding reaches
 * `HIGH` only when a rule writes `threat`, never by inference from `severity`. This file measures
 * the MCP surface, so the finding is a fixture and the refusal is raised by the ingest service as
 * the coordinator raises it — not a provoked cyclic KG stack, which would measure the detector: on
 * that REAL `pending` record the store built, the token is one `resolve_pending_resolution` accepts.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { IngestBlockedByThreat } from "../dimensions/coordinator.js";
import type { StoredWikiWrite } from "../dimensions/wiki/store-dimension.js";
import type { FindingRemediation } from "../linter/remediation.js";
import type { LintResult } from "../linter/types.js";
import { findAcceptance } from "../services/resolution/acceptance-store.js";
import { createPendingResolution, readPendingResolution } from "../services/resolution/pending-store.js";
import { useMcpRoot } from "../../../../test/fixtures/mcp-test-env.js";
import { withStackEnv } from "../../../../test/fixtures/stack-env.js";
import { registerWikiTools } from "./tools.js";

/** The refusal the mocked ingest raises, while a case asks for one. */
const block = vi.hoisted(() => ({ error: null as Error | null }));

vi.mock("../services/ingest/service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/ingest/service.js")>();
  return {
    ...actual,
    ingestSource: async (...args: Parameters<typeof actual.ingestSource>) => {
      // The armed refusal is thrown, not returned: the coordinator raises it that way too.
      if (block.error !== null) throw block.error;
      return actual.ingestSource(...args);
    },
  };
});

/** The justification this surface records; a decision that states none is refused (S2, S3). */
const MCP_MOTIVE = "the MCP reviewer read both releases and accepted the newer claim";
/** The document the block held, deliberately eccentric so a re-run compile could not reproduce it. */
const MCP_DOCUMENT = "---\ntitle: Contested Claim\n---\n\nthe newer release restates the contested claim\n";
/** The prepared write the record holds, replayed verbatim by the commit (S8, S11). */
const MCP_ARTIFACT: StoredWikiWrite = {
  input: {
    source: "https://example.test/contested",
    title: "Contested Claim",
    document: MCP_DOCUMENT,
    body: "the newer release restates the contested claim",
  },
  slug: "contested-claim",
  writeStatus: "created",
};
/** The per-finding text carried to the decision surface unchanged (S9). */
const MCP_REMEDIATION: readonly FindingRemediation[] = [
  {
    findingId: "wf:0000000000000e01",
    whatIsWrong: "the page claims a release date that the linked source contradicts",
    whatMustChange: "restate the release date from the linked source, then re-ingest the page",
  },
];
/** The blocking finding the injected refusal names: a fixture, not the real `kg.relationship-cycle`. */
const MCP_FINDING: LintResult = {
  rule: "fixture-high-threat",
  severity: "error",
  file: "sources/contested-claim.md",
  message: "the held page contradicts the source it cites",
  threat: "HIGH",
};
/** A token that is a valid filename, so only a record's CONTENT can be what refuses it. */
const ABSENT_TOKEN = "res_00000000000000000000000000";

/** The temp workspace the shared fixture owns, created and removed per case. */
const workspace = useMcpRoot("llmwiki-mcp-resolutions");

afterEach(() => {
  block.error = null;
});

/** The Stack the harness installed for this case. */
function stackOf(env: NodeJS.ProcessEnv): string {
  return env.AKS_STACK_ID ?? "";
}

/** One blocked ingest, created through the store's own creation path. */
async function heldFor(root: string, stackId: string) {
  return createPendingResolution({
    root,
    stackId,
    resolutionKeys: ["wf:0000000000000e01"],
    evidenceFingerprints: [""],
    findingIds: ["wf:0000000000000e01"],
    remediation: MCP_REMEDIATION,
    artifact: MCP_ARTIFACT,
  });
}

/** The fixture root, the Stack, and one held record — what every decision case starts from. */
async function heldCase(env: NodeJS.ProcessEnv) {
  const root = workspace.value;
  const stackId = stackOf(env);
  return { root, stackId, record: await heldFor(root, stackId) };
}

/** The file names under `sources/` of the fixture workspace. */
async function publishedUnder(root: string): Promise<readonly string[]> {
  return [...(await readdir(path.join(root, "sources")).catch(() => [] as string[]))].sort();
}

/** One MCP envelope, as a client reads it. */
interface Envelope {
  content: Array<{ type: string; text: string }>;
  structuredContent?: { result: unknown };
  isError?: boolean;
}

/** The real wiki tool set over one root, which is the surface a client talks to. */
function serverFor(root: string): McpServer {
  const instance = new McpServer({ name: "llmwiki-resolution-test", version: "0.0.0" });
  registerWikiTools(instance, root);
  return instance;
}

/**
 * Invoke one registered tool, exactly as `test/mcp-server.test.ts` does: through the handler the
 * protocol layer would call, with no transport in the way.
 */
async function callTool(server: McpServer, name: string, args: Record<string, unknown>): Promise<Envelope> {
  const tools = (server as unknown as {
    _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<Envelope> }>;
  })._registeredTools;
  const tool = tools[name];
  if (tool === undefined) throw new Error(`this server registers no '${name}' tool`);
  return tool.handler(args);
}

/** Take one decision through the tool a client would call. */
function decide(
  server: McpServer,
  stackId: string,
  token: string,
  action: "justify" | "reject",
  motive: string = MCP_MOTIVE,
): Promise<Envelope> {
  return callTool(server, "resolve_pending_resolution", { stackId, token, action, motive });
}

/** The structured payload of a result the case expects to have succeeded. */
function payloadOf(outcome: Envelope): Record<string, unknown> {
  expect(outcome.isError, `the tool refused: ${outcome.content[0]?.text ?? ""}`).toBeFalsy();
  return outcome.structuredContent?.result as Record<string, unknown>;
}

/** The text a refused call carries, so a case can assert the reason is NAMEABLE. */
function refusalText(outcome: Envelope): string {
  expect(outcome.isError).toBe(true);
  return outcome.content[0]?.text ?? "";
}

describe("a waiting decision is readable over MCP (S4)", () => {
  it("lists it without the held artifact", async () => {
    await withStackEnv("mcp-resolutions-list", async (env) => {
      const { root, stackId, record } = await heldCase(env);

      const result = payloadOf(await callTool(serverFor(root), "list_pending_resolutions", { stackId }));

      expect(result["pending"]).toEqual([
        {
          token: record.token,
          stackId,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          resolutionKeys: record.resolutionKeys,
          findingIds: record.findingIds,
          remediation: MCP_REMEDIATION,
        },
      ]);
      // S4's listing is a decision list, not a document download.
      expect(JSON.stringify(result)).not.toContain("artifact");
    });
  }, 30_000);
});

describe("justify over MCP publishes exactly what the human saw (S2)", () => {
  it("publishes the held document and answers the outcome", async () => {
    await withStackEnv("mcp-resolutions-justify", async (env) => {
      const { root, stackId, record } = await heldCase(env);

      const result = payloadOf(await decide(serverFor(root), stackId, record.token, "justify"));

      expect(result["outcome"]).toBe("justified");
      expect(await readFile(String(result["artifactPath"]), "utf-8")).toBe(MCP_DOCUMENT);
      expect(await publishedUnder(root)).toEqual(["contested-claim.md"]);
      expect((await readPendingResolution(root, record.token))?.status).toBe("resolved");
    });
  }, 30_000);

  it("refuses a second justify as a result, not a transport error", async () => {
    await withStackEnv("mcp-resolutions-twice", async (env) => {
      const { root, stackId, record } = await heldCase(env);
      const server = serverFor(root);

      payloadOf(await decide(server, stackId, record.token, "justify"));
      const second = await decide(server, stackId, record.token, "justify");

      expect(refusalText(second)).toContain("not-pending");
      expect((second.structuredContent?.result as { reason?: string }).reason).toBe("not-pending");
    });
  }, 30_000);
});

describe("reject over MCP writes nothing and names what must change (S3)", () => {
  it("answers the per-finding change and publishes no page", async () => {
    await withStackEnv("mcp-resolutions-reject", async (env) => {
      const { root, stackId, record } = await heldCase(env);

      const result = payloadOf(await decide(serverFor(root), stackId, record.token, "reject"));

      expect(result["outcome"]).toBe("rejected");
      const remediation = result["remediation"] as readonly FindingRemediation[];
      expect(remediation[0]?.whatMustChange).toBe(MCP_REMEDIATION[0]?.whatMustChange);
      expect(remediation[0]?.whatMustChange).not.toBe(remediation[0]?.whatIsWrong);
      expect(String(result["nextStep"])).toContain("re-ingest");
      expect(await publishedUnder(root)).toEqual([]);
      expect(await findAcceptance(root, stackId, record.resolutionKeys[0] ?? "")).toBeNull();
    });
  }, 30_000);
});

describe("a refusal is an answerable result, never a 500 (S2, S3)", () => {
  it("names each reason it refuses", async () => {
    await withStackEnv("mcp-resolutions-refusals", async (env) => {
      const root = workspace.value;
      const stackId = stackOf(env);
      const server = serverFor(root);
      const cases = [
        { token: "../../etc/passwd", motive: MCP_MOTIVE, reason: "malformed-token" },
        { token: ABSENT_TOKEN, motive: MCP_MOTIVE, reason: "unresolvable-record" },
        { token: "not-yet-created", motive: "   ", reason: "missing-motive" },
      ];

      for (const entry of cases) {
        const outcome = await decide(server, stackId, entry.token, "reject", entry.motive);
        expect(refusalText(outcome)).toContain(entry.reason);
        expect((outcome.structuredContent?.result as { reason?: string }).reason).toBe(entry.reason);
      }
      expect(await publishedUnder(root)).toEqual([]);
    });
  }, 30_000);
});

describe("a blocked ingest hands the caller a token over MCP (S1, S4)", () => {
  it("answers a structured refusal carrying the pending payload", async () => {
    await withStackEnv("mcp-resolutions-blocked", async (env) => {
      const { root, stackId, record } = await heldCase(env);
      block.error = new IngestBlockedByThreat({ decision: "review", causes: [MCP_FINDING] }, [], {
        token: record.token, resolutionKeys: record.resolutionKeys, remediation: MCP_REMEDIATION,
      });

      const outcome = await callTool(serverFor(root), "ingest_source", {
        source: "https://example.test/contested", stackId,
      });

      expect(refusalText(outcome)).toContain(record.token);
      const result = outcome.structuredContent?.result as {
        code?: string;
        pending?: { token?: string; remediation?: readonly FindingRemediation[] };
      };
      expect(result.code).toBe("ingest_blocked_by_threat");
      expect(result.pending?.token).toBe(record.token);
      expect(result.pending?.remediation?.[0]?.whatMustChange).toBe(MCP_REMEDIATION[0]?.whatMustChange);
      // The token the refusal named is one the decision surface actually accepts.
      const decided = await decide(serverFor(root), stackId, record.token, "reject");
      expect(payloadOf(decided)["outcome"]).toBe("rejected");
    });
  }, 30_000);
});
