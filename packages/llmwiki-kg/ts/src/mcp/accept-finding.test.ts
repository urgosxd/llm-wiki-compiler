/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding.test.ts
 * @description S25, S26, S27, S29: `accept_finding` is a separate MCP surface that receives an id,
 * recomputes the report itself, and answers a named refusal — never a payload the detector built.
 *
 * ## Why every case drives a real `Client` over the in-memory transport
 *
 * `callTool` is a function a test can call directly, and a tool registered in no `tools/list` would
 * still pass that way. An agent reaches a tool by reading the inventory the server advertises, so
 * every case here connects the SDK's own client: the tool has to be listed AND answer, and the
 * argument refusals are observed on the wire rather than inside the handler.
 *
 * ## Why the ids come from `lint_kg` and are never written out
 *
 * S3 says `findingId` is the ONLY value that crosses between the detector and the writer. A hex
 * constant in this file would be a claim no reader can check and would keep passing after the
 * derivation changed, so each case asks `lint_kg` for a live report and takes the id from it — which
 * also proves the two tools share ONE derivation instead of two.
 *
 * ## Why one fixture fires all six rules at once
 *
 * S25's vocabulary is per rule, so a case that fired one rule per Stack could agree with the
 * classification registry while missing a rule the registry never named. One Stack holding an
 * orphan, an unlinked co-observed pair, an undeclared entity type, a declared type at zero, a
 * relationship whose endpoint breaks the declared domain, and a declaration that is silent about
 * acyclicity produces exactly one finding per rule, and the case walks them by rule id.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { KG_MISSING_RELATION_RULE } from "../core/lint/missing-relation.js";
import { KG_ORPHAN_ENTITY_RULE } from "../core/lint/orphan-entity.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../core/lint/relationship-consistency.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
} from "../core/lint/type-consistency.js";
import { KG_RELATIONSHIP_UNATTRIBUTED_RULE } from "../core/rdf/rules.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { entityRef } from "../routes/ingest/candidates.js";
import {
  idOf,
  kgAxisStack,
  withKgAxisFixture,
  type KgAxisFixture,
} from "../testing/kg-axis-suite.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "accept-finding-test-client";

/** A Stack id with the canonical lowercase-UUID shape the argument guard accepts. */
const VALID_STACK = "20efd96a-f6e1-4994-8812-65113f8db4db";

/** The six rule ids the lint can fire, in the order `lintKgStack` concatenates its findings. */
const RULES = [
  KG_ORPHAN_ENTITY_RULE,
  KG_MISSING_RELATION_RULE,
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
] as const;

/** Every rule but the orphan one, which is the only rule whose subject names a row. */
const UNSUPPORTED_RULES = RULES.filter((rule) => rule !== KG_ORPHAN_ENTITY_RULE);

/** The declaration the fixture stores: `ORGANIZATION` is declared with no row, `SYSTEM` undeclared. */
const ONTOLOGY = {
  entityTypes: ["COMPANY", "ORGANIZATION", "PERSON"],
  relationshipTypes: ["EMPLOYS"],
  relationships: [{ type: "EMPLOYS", domains: ["COMPANY"], ranges: ["PERSON"] }],
};

/** Three rows: `Ledger` is joined to nothing, and the edge out of `Ada` breaks the domain. */
const ENTITIES = [
  { name: "Acme", type: "COMPANY", identityKey: "acme" },
  { name: "Ada", type: "PERSON", identityKey: "ada" },
  { name: "Ledger", type: "SYSTEM", identityKey: "ledger" },
] as const;

/** One served finding, narrowed to the two fields this surface is allowed to know. */
interface ServedFinding {
  readonly rule: string;
  readonly id: string;
}

/** The `lint_kg` payload as this file reads it. */
interface Report {
  readonly findings: readonly ServedFinding[];
}

/** The refusal payload the tool answers, as this file reads it. */
interface Refusal {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/** The `lint_kg` report for one Stack, read through the surface an agent would use. */
async function reportOf(client: Client, stackId: string): Promise<Report> {
  return payloadOf(await client.callTool({ name: "lint_kg", arguments: { stackId } })) as Report;
}

/** Every live id a report holds for `rule`, in the report's own order. */
function idsFor(report: Report, rule: string): readonly string[] {
  return report.findings.filter((finding) => finding.rule === rule).map((finding) => finding.id);
}

/** The first live id a report holds for `rule`, refusing a report that carries none. */
function idFor(report: Report, rule: string): string {
  const [first] = idsFor(report, rule);
  expect(first, `the report carries no finding for ${rule}`).toBeDefined();
  return first ?? "";
}

/**
 * Ask for one finding's acceptance.
 *
 * @returns The refusal payload, plus the answer's own `isError` flag — read through a cast because
 *   the protocol result is a union in which not every member declares the field.
 */
async function refusalFor(
  client: Client,
  stackId: string,
  findingId: string,
): Promise<{ readonly flagged: boolean | undefined; readonly payload: Refusal }> {
  const answer = await client.callTool({
    name: "accept_finding",
    arguments: { stackId, findingId },
  });
  return {
    flagged: (answer as { isError?: boolean | undefined }).isError,
    payload: payloadOf(answer) as Refusal,
  };
}

/**
 * Connect, read this Stack's report, and ask for one live finding's acceptance — then close.
 *
 * Both Stack-based cases below open the same way, and one copy of that prologue per case is the
 * drift nobody needs: the rule whose finding is asked for is the only thing that differs, so the
 * rule is the only argument. The client is closed on every path, including a failing assertion.
 *
 * @param fixture - The fixture whose Stack is read.
 * @param rule - The rule whose live finding the refusal is asked for.
 * @returns The report it was read from, and the answer to the request.
 */
async function refusalFromFixture(
  fixture: KgAxisFixture,
  rule: string,
): Promise<{
  readonly report: Report;
  readonly flagged: boolean | undefined;
  readonly payload: Refusal;
}> {
  const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
  try {
    const report = await reportOf(mcp.client, fixture.stackId);
    const answer = await refusalFor(mcp.client, fixture.stackId, idFor(report, rule));
    return { report, ...answer };
  } finally {
    await mcp.close();
  }
}

/** One entity row per identity key, plus the pair's shared chunk: A5 and A6 both fire on this. */
async function seedSixRules(fixture: KgAxisFixture): Promise<void> {
  await fixture.ontology(ONTOLOGY);
  const ids = await fixture.namedEntities(ENTITIES);
  const documentId = await fixture.document();
  // Ada -> Acme: `PERSON` is outside the declared domain `COMPANY`, so A9 fires too.
  await fixture.relationships([...ids.values()], [["EMPLOYS", 1, 0]]);
  for (const key of ["acme", "ledger"] as const) {
    await fixture.client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${fixture.stackId}, 'entity', ${entityRef(documentId, key)}, ${documentId}, 0, ${key})`;
  }
}

/**
 * Run one case over a Stack that fires all six rules, with its report already read.
 *
 * Both of this file's six-rule cases open the same way — seed the fixture, connect the client,
 * read the report — and one copy of that prologue per case is a drift nobody needs: the fixture
 * name is the only thing that differs between them, so it is the only argument. The client is
 * closed on every path, including a failing assertion.
 *
 * @param name - The fixture name, unique per case so two cases never share stored rows.
 * @param body - The case, handed the connected client, the Stack id and the report.
 */
async function withSeededReport(
  name: string,
  body: (context: {
    readonly client: Client;
    readonly stackId: string;
    readonly report: Report;
  }) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(name, async (fixture) => {
    await seedSixRules(fixture);
    const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
    try {
      await body({
        client: mcp.client,
        stackId: fixture.stackId,
        report: await reportOf(mcp.client, fixture.stackId),
      });
    } finally {
      await mcp.close();
    }
  });
}

describe("accept_finding — the surface it advertises", () => {
  it("declares exactly stackId and findingId, and never reuses the lint's own sentence", async () => {
    const { client, close } = await connectMcpClient({}, CLIENT_NAME);
    try {
      const tool = (await client.listTools()).tools.find((entry) => entry.name === "accept_finding");
      expect(tool).toBeDefined();
      const properties = (tool?.inputSchema.properties ?? {}) as Record<string, unknown>;
      // S29: two arguments, no third, and never a finding object the detector could build.
      expect(Object.keys(properties)).toEqual(["stackId", "findingId"]);
      expect(tool?.inputSchema.required).toEqual(["stackId", "findingId"]);
      // S29: "No LLM call, and nothing is written." is exactly the claim this tool breaks.
      expect(tool?.description ?? "").not.toContain("No LLM call, and nothing is written.");
      expect(tool?.description ?? "").toContain("It writes nothing and calls no model.");
    } finally {
      await close();
    }
  });
});

describe("accept_finding — a malformed argument", () => {
  it("refuses a malformed argument before it reads anything, and never resolves an object", async () => {
    const { client, close } = await connectMcpClient({}, CLIENT_NAME);
    try {
      const absent = await client.callTool({ name: "accept_finding", arguments: {} });
      expect(textOf(absent)).toBe("Error: 'stackId' must be provided.");
      expect(absent.isError).toBe(true);

      const noId = await client.callTool({
        name: "accept_finding",
        arguments: { stackId: VALID_STACK },
      });
      expect(textOf(noId)).toBe("Error: 'findingId' must be provided.");
      expect(noId.isError).toBe(true);

      // S3: a finding object on the wire is a malformed argument, not something to look up.
      const object = await client.callTool({
        name: "accept_finding",
        arguments: { stackId: VALID_STACK, findingId: { rule: KG_ORPHAN_ENTITY_RULE } },
      });
      expect(textOf(object)).toBe("Error: 'findingId' must be a string.");
      expect(object.isError).toBe(true);

      const badStack = await client.callTool({
        name: "accept_finding",
        arguments: { stackId: "not-a-stack", findingId: "kgf:0000000000000000" },
      });
      expect(badStack.isError).toBe(true);
    } finally {
      await close();
    }
  });
});

describe("accept_finding — every rule reaches the writer", () => {
  it("answers a named refusal for all six rule ids, and none of them is a success", async () => {
    await withSeededReport("accept-six-rules", async ({ client, stackId, report }) => {
      // One finding per rule, so the walk below visits each rule once and no rule twice.
      expect(report.findings.map((finding) => finding.rule)).toEqual([...RULES]);
      const answers = [];
      for (const rule of RULES) {
        answers.push(await refusalFor(client, stackId, idFor(report, rule)));
      }
      const payloads = answers.map((entry) => entry.payload);
      // Nothing is accepted in this unit (S26, S28), and no answer is an error envelope (S27).
      expect(payloads.map((payload) => payload.outcome)).toEqual(RULES.map(() => "refused"));
      expect(payloads.map((payload) => payload.acceptedCount)).toEqual(RULES.map(() => 0));
      expect(payloads.map((payload) => payload.rule)).toEqual([...RULES]);
      expect(answers.filter((entry) => entry.flagged === true)).toEqual([]);
      // The five rules whose subject is not a row identity, each refused by name (S25).
      for (const rule of UNSUPPORTED_RULES) {
        const payload = payloads.find((entry) => entry.rule === rule);
        expect(payload?.reason).toBe(`unsupported_finding_rule:${rule}`);
        expect(payload?.message).toContain(rule);
      }
      // The orphan finding resolves to exactly one row, so acceptance is representable and absent.
      expect(payloads[0]?.reason).toBe("acceptance_unavailable");
    });
  });
});

describe("accept_finding — a rule id the anchor registry never named", () => {
  it("refuses it through the fallback entry, naming the anchor it has no entry for", async () => {
    await withKgAxisFixture("accept-anchorless-rule", async (fixture) => {
      // One relationship of THIS Stack pointing at ANOTHER Stack's entity: the endpoint the shape
      // judges states no type in this Stack's projection, so A9's adapter reports its coverage
      // diagnostic instead of a pair — a rule id the anchor registry never classified.
      const elsewhere = await kgAxisStack(fixture.client, "accept-anchorless-rule-elsewhere");
      const foreign = await elsewhere.namedEntities([{ name: "Acme", type: "COMPANY" }]);
      const local = await fixture.namedEntities([{ name: "Ada", type: "PERSON" }]);
      await fixture.ontology(ONTOLOGY);
      await fixture.relationships([idOf(foreign, "Acme"), idOf(local, "Ada")], [["EMPLOYS", 0, 1]]);
      const { report, flagged, payload } = await refusalFromFixture(
        fixture,
        KG_RELATIONSHIP_UNATTRIBUTED_RULE,
      );
      // Spelled out, so a renamed constant cannot quietly change what a caller filters on.
      expect(payload.reason).toBe("unsupported_finding_rule:kg.relationship-unattributed-result");
      expect(payload.rule).toBe(KG_RELATIONSHIP_UNATTRIBUTED_RULE);
      expect(payload.outcome).toBe("refused");
      expect(payload.acceptedCount).toBe(0);
      expect(payload.findingCount).toBe(report.findings.length);
      expect(flagged).toBeUndefined();
      // The fallback's own clause: the registry declares no anchor for this rule.
      expect(payload.message).toContain("no anchor for it is declared in the rule registry");
    });
  });
});

describe("accept_finding — an id that names no finding", () => {
  it("refuses a bogus id and an id taken from another Stack's report", async () => {
    await withKgAxisFixture("accept-alien-ids", async (fixture) => {
      await seedSixRules(fixture);
      const other = await kgAxisStack(fixture.client, "accept-alien-ids-other");
      await other.ontology(ONTOLOGY);
      await other.namedEntities(ENTITIES);
      const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
      try {
        const otherReport = await reportOf(mcp.client, other.stackId);
        const alienId = idFor(otherReport, KG_ORPHAN_ENTITY_RULE);
        const bogus = await refusalFor(mcp.client, fixture.stackId, "kgf:0000000000000000");
        const alien = await refusalFor(mcp.client, fixture.stackId, alienId);
        for (const { flagged, payload } of [bogus, alien]) {
          expect(payload.outcome).toBe("refused");
          expect(payload.reason).toBe("finding_not_found");
          // S25: no finding matched, so the rule is not named, and this is not an error envelope.
          expect(payload.rule).toBeNull();
          expect(flagged).toBeUndefined();
        }
        expect(bogus.payload.findingId).toBe("kgf:0000000000000000");
        expect(alien.payload.findingId).toBe(alienId);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("accept_finding — a subject that names more than one row", () => {
  it("refuses `subject_ambiguous` for an orphan name two rows carry", async () => {
    await withKgAxisFixture("accept-ambiguous", async (fixture) => {
      // Two rows, one name, two identity keys: the schema's only uniqueness is the identity key.
      await fixture.namedEntities([
        { name: "Jordan", type: "SYSTEM", identityKey: "jordan-one" },
        { name: "Jordan", type: "SYSTEM", identityKey: "jordan-two" },
      ]);
      const { flagged, payload } = await refusalFromFixture(fixture, KG_ORPHAN_ENTITY_RULE);
      expect(payload.reason).toBe("subject_ambiguous");
      expect(payload.rule).toBe(KG_ORPHAN_ENTITY_RULE);
      expect(payload.message).toContain("Jordan");
      expect(payload.message).toContain("2");
      expect(flagged).toBeUndefined();
    });
  });
});

describe("accept_finding — the counts a later store must satisfy", () => {
  it("reports the report's own finding count and an acceptedCount of zero, in a fixed order", async () => {
    await withSeededReport("accept-counts", async ({ client, stackId, report }) => {
      const { payload } = await refusalFor(client, stackId, "kgf:0000000000000000");
      // S26: `accepted` will be findingCount unchanged + acceptedCount 1; `repaired` both
      // unchanged and the finding absent next run. The pair has to exist to be told apart.
      expect(Object.keys(payload)).toEqual([
        "outcome",
        "findingId",
        "rule",
        "reason",
        "findingCount",
        "acceptedCount",
        "message",
      ]);
      expect(payload.findingCount).toBe(report.findings.length);
      expect(payload.findingCount).toBeGreaterThan(0);
      expect(payload.acceptedCount).toBe(0);
    });
  });
});
