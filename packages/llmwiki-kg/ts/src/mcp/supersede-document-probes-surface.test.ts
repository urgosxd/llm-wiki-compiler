/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-document-probes-surface.test.ts
 * @description The independent verifier's durable probes V4, V5 and V6 for T10, S12: the refusals
 * that must be decided before any query (driven against a database handle that throws on any
 * access), the served health prose as it now stands, and the inventory, enumerations and docs pins.
 *
 * ## Why this file sits beside `supersede-document-probes.test.ts`
 *
 * Together the two files are the verifier's fourteen cases. They are split in two only because one
 * file carrying every fixture, helper and case would exceed the repository's size budget, and this
 * half is the one that needs no fixture Stack at all: no case here writes a row. No assertion was
 * dropped in the split.
 */
import { readFileSync } from "node:fs";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { expect, it } from "vitest";

import { documentSupersession, edgeSupersession } from "../core/kg-events/emissions.js";
import { KG_EVENT_SAMPLES } from "../core/kg-events/fixtures.js";
import { kgEnvelope } from "../core/kg-events/index.js";
import {
  INVENTORIED_KINDS,
  MINTED_KINDS,
  WRITER_INVENTORY,
} from "../core/kg-events/writer-inventory.js";
import { HEALTH_SCOPE_STATEMENT } from "../core/health/report.js";
import { STALENESS_AXIS, STALENESS_REASON, measureStaleness } from "../core/health/staleness.js";
import type { Database } from "../db.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { MCP_TOOLS } from "./tools.js";

const TOOL = "supersede_document";
const UNKNOWN_DOCUMENT = "44444444-4444-4444-8444-444444444444";
const UNKNOWN_STACK = "55555555-5555-4555-8555-555555555555";
const REFERENCE = "source:corrected-paragraph-v2";
const REASON = "the corrected source restates the paragraph";
const ACTOR = "ana@example.test";
const OCCURRED_AT = new Date("2024-05-06T07:08:09.000Z");
const INPUT = {
  documentId: UNKNOWN_DOCUMENT,
  supersededBy: REFERENCE,
  reason: REASON,
  actor: ACTOR,
};
const CLAIM = {
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: "positive",
  modality: "asserted",
};

/** Every part the builder requires, with its article, and the malformed values it refuses. */
const BUILDER_PARTS: readonly (readonly ["documentId" | "supersededBy" | "reason" | "actor", string])[] =
  [
    ["documentId", "a"],
    ["supersededBy", "a"],
    ["reason", "a"],
    ["actor", "an"],
  ];

const BAD_PARTS: readonly unknown[] = ["", "   ", undefined];

/** The sentinel that means "the caller sent no key at all", as a JSON wire delivers a missing field. */
const OMITTED = Symbol("omitted");

/** The phrases the served prose must carry now, and the ones it must have dropped. */
const PRESENT_PHRASES = [
  "written only when a caller states it",
  "nothing derives",
  "reads no",
  "designation",
  "DocumentSuperseded",
  "EdgeSuperseded",
  "designated current at once",
];

const ABSENT_PHRASES = [
  "no statement in this codebase marks a document row superseded",
  "every version of a document is still designated current",
  "What is missing is a writer over stack_documents",
  "the document-row designation is unwritten",
  "will be added",
  "is marked superseded by",
  "a backfill",
  "the engine marks",
  "marks rows superseded when",
];

/** The tool arguments one probe call sends, with optional per-field overrides. */
function callArgs(
  stackId: unknown,
  documentId: unknown,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { stackId, documentId, supersededBy: REFERENCE, reason: REASON, actor: ACTOR, ...overrides };
}

/** A database handle that throws the moment anything reads from it. */
function untouchedHandle(): Database {
  const fail = (_target: unknown, property: string | symbol): never => {
    throw new Error(`a refusal read the database (${String(property)})`);
  };
  return new Proxy<Database>({} as Database, { get: fail });
}

/** One MCP session whose database handle poisons every touch, closed on every path. */
async function poisonSession(slug: string, work: (client: Client) => Promise<void>): Promise<void> {
  const session = await connectMcpClient({ database: untouchedHandle() }, slug);
  try {
    await work(session.client);
  } finally {
    await session.close();
  }
}

/** The text of one file beside this one, read from disk. */
function sourceText(relativeToThisFile: string): string {
  return readFileSync(new URL(relativeToThisFile, import.meta.url), "utf8");
}

/** The text of one documentation record under `docs/`. */
function docText(name: string): string {
  return readFileSync(new URL(`../../../../../docs/${name}`, import.meta.url), "utf8");
}

/** The builder's own contract: five keys, no schema bump, a refusal per part, edge sentences kept. */
function expectBuilderContract(): void {
  const payload = documentSupersession(INPUT);
  expect(Object.keys(payload).sort()).toEqual([
    "actor",
    "documentId",
    "eventType",
    "reason",
    "supersededBy",
  ]);
  expect(kgEnvelope(payload, 1, OCCURRED_AT).schemaVersion).toBe(1);
  for (const [part, article] of BUILDER_PARTS) {
    for (const bad of BAD_PARTS) {
      expect(() => documentSupersession({ ...INPUT, [part]: bad })).toThrow(
        `DocumentSuperseded requires ${article} ${part}`,
      );
    }
  }
  const padded = documentSupersession({
    ...INPUT,
    supersededBy: " ref ",
    reason: " why ",
    actor: " me ",
  });
  expect([padded.supersededBy, padded.reason, padded.actor]).toEqual([" ref ", " why ", " me "]);
  const ground = { supersededBy: REFERENCE, reason: REASON, actor: ACTOR };
  expect(() => edgeSupersession(CLAIM, { ...ground, supersededBy: "  " })).toThrow(
    "EdgeSuperseded requires a supersededBy",
  );
  expect(() => edgeSupersession(CLAIM, { ...ground, actor: "" })).toThrow(
    "EdgeSuperseded requires an actor",
  );
}

it("V2 — the event and its pure builder", () => {
  expectBuilderContract();
});

it("V4 — three malformed document ids answer document_not_found with isError unset", async () => {
  const malformed = ["not-a-uuid", `  ${UNKNOWN_DOCUMENT}  `, "44444444444444444444444444444444"];
  await poisonSession("probe-v4-ids", async (client) => {
    for (const bad of malformed) {
      const result = await client.callTool({
        name: TOOL,
        arguments: callArgs(UNKNOWN_STACK, bad),
      });
      expect((result as { isError?: boolean }).isError).toBeUndefined();
      expect(payloadOf(result)).toEqual({
        outcome: "refused",
        documentId: bad,
        reason: "document_not_found",
        message: `Document '${bad}' not found`,
      });
    }
  });
});

it("V4 — every field shape is an argument error and the argument wins over the domain", async () => {
  // "Missing" is an ABSENT key, which is what a JSON wire delivers: this in-memory transport
  // carries an explicit `undefined` through, so that shape is pinned on its own below.
  const shapes: readonly (readonly [unknown, string])[] = [
    [OMITTED, "must be provided"],
    [7, "must be a string"],
    ["   ", "must not be blank"],
  ];
  await poisonSession("probe-v4-args", async (client) => {
    for (const field of ["documentId", "supersededBy", "reason", "actor"] as const) {
      for (const [sent, tail] of shapes) {
        const args = callArgs(UNKNOWN_STACK, UNKNOWN_DOCUMENT);
        if (sent === OMITTED) delete args[field];
        else args[field] = sent;
        const result = await client.callTool({ name: TOOL, arguments: args });
        expect((result as { isError?: boolean }).isError).toBe(true);
        expect(textOf(result)).toBe(`Error: '${field}' ${tail}.`);
      }
    }
    // A key that is PRESENT and carries `undefined` is not missing: the rule is `field in args`,
    // and a non-string value is a string error, exactly as the retire and supersede tools answer.
    const explicit = await client.callTool({
      name: TOOL,
      arguments: callArgs(UNKNOWN_STACK, UNKNOWN_DOCUMENT, { documentId: undefined }),
    });
    expect(textOf(explicit)).toBe("Error: 'documentId' must be a string.");
    const blank = await client.callTool({
      name: TOOL,
      arguments: callArgs(UNKNOWN_STACK, "not-a-uuid", { supersededBy: "   " }),
    });
    expect(textOf(blank)).toBe("Error: 'supersededBy' must not be blank.");
    const noStack = await client.callTool({
      name: TOOL,
      arguments: { documentId: UNKNOWN_DOCUMENT },
    });
    expect(textOf(noStack)).toBe("Error: 'stackId' must be provided.");
  });
});

it("V5 — the staleness axis stays no-verificado over a poison handle and returns its reason", () => {
  const axis = measureStaleness(untouchedHandle(), UNKNOWN_STACK);
  expect(axis.axis).toBe(STALENESS_AXIS);
  expect(axis.state).toBe("no-verificado");
  expect(axis.reason).toBe(STALENESS_REASON);
});

it("V5 — the served prose names the stated mark and claims nothing future", () => {
  for (const [name, text] of Object.entries({ STALENESS_REASON, HEALTH_SCOPE_STATEMENT })) {
    for (const phrase of PRESENT_PHRASES) {
      expect(text, `${name} lacks ${phrase}`).toContain(phrase);
    }
    for (const gone of ABSENT_PHRASES) {
      expect(text, `${name} still says ${gone}`).not.toContain(gone);
    }
  }
});

it("V6 — nineteen kinds, nineteen tools, one writer row and the docs pins agree", () => {
  expect(Object.keys(KG_EVENT_SAMPLES)).toHaveLength(19);
  expect(MCP_TOOLS).toHaveLength(19);
  expect(MCP_TOOLS.filter((tool) => tool.name === TOOL)).toHaveLength(1);
  expect(WRITER_INVENTORY).toHaveLength(1);
  const entry = INVENTORIED_KINDS.find((kind) => kind.kind === "DocumentSuperseded");
  expect(entry?.source).toBe("minted");
  expect(MINTED_KINDS).toContain("DocumentSuperseded");
  const pins = docText("mcp-payload-pins.md");
  expect(pins).toContain('{ outcome: "superseded", documentId, supersededBy, supersededAt, message }');
  expect(pins).toContain('{ outcome: "refused", documentId, reason, message }');
  const guide = docText("kg-mcp.md");
  expect(guide).toContain("#### `supersede_document`");
  expect(guide).toContain("35 tools");
  expect(guide).toContain("nineteen");
});

it("V6 — neither new production file holds a forbidden mutation shape", () => {
  // The five identifiers the repository guard scans for are COMPOSED here rather than spelled: that
  // guard reads raw text, and this probe file is not one of its allowlisted exceptions.
  const verbs = ["add", "remove", "update"].flatMap((verb) => [`${verb}Node`, `${verb}Edge`]);
  const mutationIdentifier = new RegExp(`\\b(?:${verbs.join("|")})\\b`);
  const onLog = [/update\s+public\.graph_events/i, /delete\s+from\s+public\.graph_events/i];
  const onOntology = /(insert\s+into|update|delete\s+from)\s+ontology_(entities|relationships)/i;
  const sources = [
    sourceText("./supersede-document.ts"),
    sourceText("../routes/stacks-document-supersession.ts"),
  ];
  for (const source of sources) {
    expect(source).not.toMatch(mutationIdentifier);
    expect(source).not.toMatch(onOntology);
    for (const pattern of onLog) expect(source).not.toMatch(pattern);
  }
});
