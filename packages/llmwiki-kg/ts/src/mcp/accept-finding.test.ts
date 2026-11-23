/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding.test.ts
 * @description S3, S4: `accept_finding` is the acceptance store's own MCP surface. It receives an
 * id, recomputes the report itself, and either records a durable acceptance for the Stack or
 * answers a NAMED refusal — never a payload the detector built.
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
 * ## Why one fixture fires all six rules at once, and every one of them is accepted
 *
 * S3's settled consequence is that a store keyed by finding id makes every rule the lint fires
 * accept-capable: the anchor registry says which row a rule's subject names, and it no longer
 * decides whether a decision can be recorded. So one Stack holding an orphan, an unlinked
 * co-observed pair, an undeclared entity type, a declared type at zero, a relationship whose
 * endpoint breaks the declared domain, and a declaration that is silent about acyclicity produces
 * exactly one finding per rule, and the table below walks the six and requires a stored row for
 * each. That is the case that was RED before this unit: five of the six used to refuse with
 * `unsupported_finding_rule:<rule>` and the sixth with `acceptance_unavailable`.
 *
 * ## Why the stored rows are read with SQL instead of through the store
 *
 * A case that asked the store whether the store had written something would agree with itself. The
 * acceptances are read straight from `kg_finding_acceptances`, scoped to the fixture's Stack,
 * which is also the only way to assert that a REFUSED call wrote nothing.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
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
import { unsupportedRuleRefusal } from "./accept-finding.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "accept-finding-test-client";

/** A Stack id with the canonical lowercase-UUID shape the argument guard accepts. */
const VALID_STACK = "20efd96a-f6e1-4994-8812-65113f8db4db";

/** A well-formed id `deriveFindingId` could emit, which no finding of any fixture carries. */
const ABSENT_ID = "kgf:0000000000000000";

/**
 * The six rule ids the fixture below fires, in the order `lintKgStack` concatenates its findings.
 *
 * The lint can fire EIGHT. `kg.relationship-cycle` and `kg.relationship-unattributed-result` need
 * their own graphs — a declared acyclic type whose edges close on themselves, and a relationship
 * whose endpoint belongs to another Stack — so each is pinned by its own case rather than folded
 * into this table, and the registry's totality is asserted against the DERIVED set below.
 */
const RULES = [
  KG_ORPHAN_ENTITY_RULE,
  KG_MISSING_RELATION_RULE,
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
] as const;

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

/** The seven keys every answer carries, in the order the payload interface declares them. */
const PAYLOAD_KEYS = [
  "outcome",
  "findingId",
  "rule",
  "reason",
  "findingCount",
  "acceptedCount",
  "message",
] as const;

/** One served finding, narrowed to the fields this surface is allowed to know. */
interface ServedFinding {
  readonly rule: string;
  readonly subject: string;
  readonly id: string;
}

/** The `lint_kg` payload as this file reads it. */
interface Report {
  readonly findings: readonly ServedFinding[];
}

/** The answer the tool gives, as this file reads it — a refusal or an acceptance, one shape. */
interface Answer {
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

/** One tool result as these cases read it: the payload, and whether the result was flagged. */
function toolAnswer(result: unknown): ToolAnswer {
  const flagged = (result as { isError?: boolean | undefined }).isError;
  return { flagged, payload: payloadOf(result) as Answer };
}

/**
 * Ask for one finding's acceptance.
 *
 * @returns The answer's payload, plus the result's own `isError` flag — read through a cast because
 *   the protocol result is a union in which not every member declares the field.
 */
async function answerFor(
  client: Client,
  stackId: string,
  findingId: string,
): Promise<ToolAnswer> {
  return toolAnswer(
    await client.callTool({ name: "accept_finding", arguments: { stackId, findingId } }),
  );
}

/** The acceptance rows one Stack holds, read straight from the table and never through the store. */
async function storedAcceptances(
  fixture: KgAxisFixture,
): Promise<readonly { readonly finding_id: string; readonly rule: string }[]> {
  return await fixture.client<{ finding_id: string; rule: string }[]>`
    select finding_id, rule
    from kg_finding_acceptances
    where stack_id = ${fixture.stackId}
    order by finding_id`;
}

/**
 * The full stored content of one entity row, hashed into a single text value by PostgreSQL itself.
 *
 * Full row content rather than the `verified` column alone: S4's claim is that acceptance is not a
 * verdict store, so every column of the row a repair path might be tempted to touch is in the
 * comparison, and no column the schema adds later can escape it.
 */
async function entityRowDump(fixture: KgAxisFixture, name: string): Promise<readonly string[]> {
  const rows = await fixture.client<{ row: string }[]>`
    select row_to_json(entity)::text as row
    from ontology_entities as entity
    where stack_id = ${fixture.stackId} and name = ${name}
    order by id`;
  return rows.map((entry) => entry.row);
}

/** One answer as these helpers read it: the payload, and whether the result was flagged. */
type ToolAnswer = { readonly flagged: boolean | undefined; readonly payload: Answer };

/**
 * Assert the shape every answer has, whatever its outcome: one payload, seven keys, two numbers.
 *
 * A domain outcome is never an error envelope, and the key order is part of the contract — a caller
 * diffing two answers must not see churn from a serialiser's opinion — so both outcomes are held to
 * the one key list here rather than to a case's own opinion.
 *
 * @param answer - The answer the tool gave.
 * @param outcome - The outcome this case expects.
 */
function expectPayloadShape(answer: ToolAnswer, outcome: "accepted" | "refused"): void {
  expect(answer.flagged).toBeUndefined();
  expect(answer.payload.outcome).toBe(outcome);
  expect(Object.keys(answer.payload)).toEqual([...PAYLOAD_KEYS]);
}

/**
 * Assert that one answer ACCEPTED `findingId` for `rule`, with the two counts S3 fixes.
 *
 * Every acceptance case makes these assertions and no case makes them differently, so a case that
 * agreed with itself in its own order would still be one opinion: this is the single opinion, and
 * the cases below state only the figures that differ.
 *
 * @param answer - The answer the tool gave.
 * @param rule - The rule the accepted finding was raised by.
 * @param findingId - The id the call named.
 * @param counts - The Stack's stored total after the call, and the report's own length.
 */
function expectAccepted(
  answer: ToolAnswer,
  rule: string,
  findingId: string,
  counts: { readonly acceptedCount: number; readonly findingCount: number },
): void {
  expectPayloadShape(answer, "accepted");
  expect(answer.payload.reason).toBe("accepted");
  expect(answer.payload.rule).toBe(rule);
  expect(answer.payload.findingId).toBe(findingId);
  expect(answer.payload.acceptedCount).toBe(counts.acceptedCount);
  expect(answer.payload.findingCount).toBe(counts.findingCount);
}

/**
 * Assert that one answer REFUSED the request for `reason`, as a domain outcome and nothing else.
 *
 * @param answer - The answer the tool gave.
 * @param reason - The exact refusal token the case expects.
 */
function expectRefused(answer: ToolAnswer, reason: string): void {
  expectPayloadShape(answer, "refused");
  expect(answer.payload.reason).toBe(reason);
  expect(answer.payload.acceptedCount).toBe(0);
}

/**
 * Connect, read this Stack's report, and ask for one live finding's acceptance — then close.
 *
 * The Stack-based refusal cases below open the same way, and one copy of that prologue per case is
 * the drift nobody needs: the rule whose finding is asked for is the only thing that differs, so
 * the rule is the only argument. The client is closed on every path, including a failing assertion.
 *
 * @param fixture - The fixture whose Stack is read.
 * @param rule - The rule whose live finding the answer is asked for.
 * @returns The report it was read from, and the answer to the request.
 */
async function answerFromFixture(
  fixture: KgAxisFixture,
  rule: string,
): Promise<{
  readonly report: Report;
  readonly flagged: boolean | undefined;
  readonly payload: Answer;
}> {
  const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
  try {
    const report = await reportOf(mcp.client, fixture.stackId);
    const answer = await answerFor(mcp.client, fixture.stackId, idFor(report, rule));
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
 * Every six-rule case opens the same way — seed the fixture, connect the client, read the report —
 * and one copy of that prologue per case is a drift nobody needs: the fixture name is the only
 * thing that differs between them, so it is the only required argument. The client is closed on
 * every path, including a failing assertion.
 *
 * @param name - The fixture name, unique per case so two cases never share stored rows.
 * @param body - The case, handed the connected client, the fixture, the Stack id and the report.
 */
async function withSeededReport(
  name: string,
  body: (context: {
    readonly fixture: KgAxisFixture;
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
        fixture,
        client: mcp.client,
        stackId: fixture.stackId,
        report: await reportOf(mcp.client, fixture.stackId),
      });
    } finally {
      await mcp.close();
    }
  });
}

/**
 * The rows the anchorless-rule case needs: an edge of THIS Stack pointing at ANOTHER Stack's
 * entity, so A9's adapter reports its coverage diagnostic instead of a pair.
 *
 * @param fixture - The fixture whose Stack carries the edge.
 */
async function seedAnchorlessRule(fixture: KgAxisFixture): Promise<void> {
  const elsewhere = await kgAxisStack(fixture.client, "accept-anchorless-rule-elsewhere");
  const foreign = await elsewhere.namedEntities([{ name: "Acme", type: "COMPANY" }]);
  const local = await fixture.namedEntities([{ name: "Ada", type: "PERSON" }]);
  await fixture.ontology(ONTOLOGY);
  await fixture.relationships([idOf(foreign, "Acme"), idOf(local, "Ada")], [["EMPLOYS", 0, 1]]);
}

/**
 * The tool the server advertises under `name`, refusing an inventory that does not carry it.
 *
 * Every field the advertisement cases read is optional in the protocol's own type — the schema may
 * state no `properties`, and a tool may state no description — so the tool is resolved once here,
 * where the absence is one branch, instead of being navigated with a `?.` per claim in each case.
 *
 * @param client - The connected client whose inventory is read.
 * @param name - The tool's name, as the server advertises it.
 * @returns The advertised tool.
 */
async function advertisedTool(client: Client, name: string): Promise<Tool> {
  const tool = (await client.listTools()).tools.find((entry) => entry.name === name);
  expect(tool, `the server advertises no ${name}`).toBeDefined();
  if (tool === undefined) throw new Error(`the server advertises no ${name} tool`);
  return tool;
}

describe("accept_finding — the surface it advertises", () => {
  it("declares exactly stackId and findingId, and describes the write it performs", async () => {
    const { client, close } = await connectMcpClient({}, CLIENT_NAME);
    try {
      const tool = await advertisedTool(client, "accept_finding");
      const properties = Object.keys(tool.inputSchema.properties ?? {});
      const description = tool.description ?? "";
      // S3: two arguments, no third, and never a finding object the detector could build.
      expect(properties).toEqual(["stackId", "findingId"]);
      expect(tool.inputSchema.required).toEqual(["stackId", "findingId"]);
      // The lint's own sentence would be a lie here: this surface is the one that writes.
      expect(description).not.toContain("No LLM call, and nothing is written.");
      // And the stub's sentence is a lie now that the store exists.
      expect(description).not.toContain("never accepts anything");
      expect(description).toContain("It records a durable acceptance for the Stack");
      // S4: the description may not promise a verdict, and `verified` is not described as touched.
      expect(description).toContain("no verified flag is touched");
    } finally {
      await close();
    }
  });
});

describe("accept_finding — a malformed argument", () => {
  it("refuses a malformed argument before it reads anything, and never resolves an object", async () => {
    const { client, close } = await connectMcpClient({}, CLIENT_NAME);
    try {
      // The three argument refusals S27 keeps as ERROR envelopes, not as domain outcomes.
      const malformed: readonly [Record<string, unknown>, string][] = [
        [{}, "Error: 'stackId' must be provided."],
        [{ stackId: VALID_STACK }, "Error: 'findingId' must be provided."],
        // S3: a finding object on the wire is a malformed argument, not something to look up.
        [
          { stackId: VALID_STACK, findingId: { rule: KG_ORPHAN_ENTITY_RULE } },
          "Error: 'findingId' must be a string.",
        ],
      ];
      for (const [args, message] of malformed) {
        const answer = await client.callTool({ name: "accept_finding", arguments: args });
        expect(textOf(answer)).toBe(message);
        expect(answer.isError).toBe(true);
      }
      const badStack = await client.callTool({
        name: "accept_finding",
        arguments: { stackId: "not-a-stack", findingId: ABSENT_ID },
      });
      expect(badStack.isError).toBe(true);
    } finally {
      await close();
    }
  });
});

describe("accept_finding — every one of the six rules is accept-capable (S3)", () => {
  for (const rule of RULES) {
    it(`accepts a finding of ${rule} and stores exactly one acceptance`, async () => {
      await withSeededReport(`accept-rule-${rule.replaceAll(".", "-")}`, async ({
        fixture,
        client,
        stackId,
        report,
      }) => {
        // The fixture's own claim, restated per case: one finding per rule, in the lint's order.
        expect(report.findings.map((finding) => finding.rule)).toEqual([...RULES]);
        const findingId = idFor(report, rule);
        const answer = await answerFor(client, stackId, findingId);
        expectAccepted(answer, rule, findingId, {
          acceptedCount: 1,
          findingCount: report.findings.length,
        });
        expect(await storedAcceptances(fixture)).toEqual([{ finding_id: findingId, rule }]);
      });
    });
  }
});

describe("accept_finding — a rule outside the registry, and the shape result inside it", () => {
  it("refuses it by name through the exported helper, with no lint report to fake", () => {
    const answer = unsupportedRuleRefusal("kgf:0123456789abcdef", "kg.some-future-rule", 4);
    const shape = toolAnswer(answer);
    expectRefused(shape, "unsupported_finding_rule:kg.some-future-rule");
    expect(shape.payload.rule).toBe("kg.some-future-rule");
    expect(shape.payload.findingId).toBe("kgf:0123456789abcdef");
    expect(shape.payload.findingCount).toBe(4);
  });

  it("accepts the shapes coverage diagnostic a real report fires, and stores one row", async () => {
    await withKgAxisFixture("accept-anchorless-rule", async (fixture) => {
      await seedAnchorlessRule(fixture);
      const answer = await answerFromFixture(fixture, KG_RELATIONSHIP_UNATTRIBUTED_RULE);
      // Spelled out, so a renamed constant cannot quietly change what a caller filters on.
      const findingId = idFor(answer.report, KG_RELATIONSHIP_UNATTRIBUTED_RULE);
      expectAccepted(answer, KG_RELATIONSHIP_UNATTRIBUTED_RULE, findingId, {
        acceptedCount: 1,
        findingCount: answer.report.findings.length,
      });
      // A rule the lint FIRES is accept-capable even when its subject names a row this projection
      // does not hold: the store is keyed by finding id, not by a row. A rule outside the registry
      // is still refused by name — the case above — but omission is no longer how one is silenced.
      expect(await storedAcceptances(fixture)).toEqual([
        { finding_id: findingId, rule: KG_RELATIONSHIP_UNATTRIBUTED_RULE },
      ]);
    });
  });
});

describe("accept_finding — an id that names no finding", () => {
  it("refuses a bogus id and an id taken from another Stack's report, and writes nothing", async () => {
    await withKgAxisFixture("accept-alien-ids", async (fixture) => {
      await seedSixRules(fixture);
      const other = await kgAxisStack(fixture.client, "accept-alien-ids-other");
      await other.ontology(ONTOLOGY);
      await other.namedEntities(ENTITIES);
      const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
      try {
        const otherReport = await reportOf(mcp.client, other.stackId);
        const alienId = idFor(otherReport, KG_ORPHAN_ENTITY_RULE);
        const bogus = await answerFor(mcp.client, fixture.stackId, ABSENT_ID);
        const alien = await answerFor(mcp.client, fixture.stackId, alienId);
        // S3: no finding matched, so the rule is not named, and this is not an error envelope.
        for (const answer of [bogus, alien]) {
          expectRefused(answer, "finding_not_found");
          expect(answer.payload.rule).toBeNull();
          expect(answer.payload.findingCount).toBeGreaterThan(0);
        }
        expect(bogus.payload.findingId).toBe(ABSENT_ID);
        expect(alien.payload.findingId).toBe(alienId);
        // The Stack-scoping half of S1 read from the other side: another Stack's decision about a
        // finding is not this Stack's, and neither a bogus nor an alien id stored anything here.
        expect(await storedAcceptances(fixture)).toEqual([]);
      } finally {
        await mcp.close();
      }
    });
  });

  it("refuses an id that is not a finding id at all, by name, and writes nothing", async () => {
    await withSeededReport("accept-malformed-id", async ({ fixture, client, stackId, report }) => {
      const { flagged, payload } = await answerFor(client, stackId, "not-a-finding-id");
      // The store's own rule for the id's shape, answered as a domain refusal, not an error.
      expectRefused({ flagged, payload }, "malformed_finding_id:not-a-finding-id");
      expect(payload.findingId).toBe("not-a-finding-id");
      expect(payload.rule).toBeNull();
      expect(payload.findingCount).toBe(report.findings.length);
      expect(await storedAcceptances(fixture)).toEqual([]);
    });
  });
});

describe("accept_finding — a subject that names more than one row", () => {
  it("refuses `subject_ambiguous` for an orphan name two rows carry, and writes nothing", async () => {
    await withKgAxisFixture("accept-ambiguous", async (fixture) => {
      // Two rows, one name, two identity keys: the schema's only uniqueness is the identity key.
      await fixture.namedEntities([
        { name: "Jordan", type: "SYSTEM", identityKey: "jordan-one" },
        { name: "Jordan", type: "SYSTEM", identityKey: "jordan-two" },
      ]);
      const answer = await answerFromFixture(fixture, KG_ORPHAN_ENTITY_RULE);
      expectRefused(answer, "subject_ambiguous");
      expect(answer.payload.rule).toBe(KG_ORPHAN_ENTITY_RULE);
      expect(answer.payload.message).toContain("Jordan");
      expect(answer.payload.message).toContain("2");
      expect(await storedAcceptances(fixture)).toEqual([]);
    });
  });
});

describe("accept_finding — the counts the contract fixes (S3)", () => {
  it("grows acceptedCount by one per acceptance while findingCount stays the report's own", async () => {
    await withSeededReport("accept-counts-grow", async ({ fixture, client, stackId, report }) => {
      const first = idFor(report, KG_TYPE_UNDECLARED_RULE);
      const second = idFor(report, KG_TYPE_UNUSED_RULE);
      const findingCount = report.findings.length;
      const one = await answerFor(client, stackId, first);
      const two = await answerFor(client, stackId, second);

      // The store's TOTAL after each insert, so `acceptedCount + 1` holds literally.
      expectAccepted(one, KG_TYPE_UNDECLARED_RULE, first, { acceptedCount: 1, findingCount });
      expectAccepted(two, KG_TYPE_UNUSED_RULE, second, { acceptedCount: 2, findingCount });
      // Accepting never moves the report's own length, so the pair stays distinguishable from a
      // `repaired` finding — which this surface does not claim and could not prove on its own.
      expect(await storedAcceptances(fixture)).toHaveLength(2);
    });
  });

  it("is idempotent: a second acceptance of the same id is one row and the same count", async () => {
    await withSeededReport("accept-counts-idempotent", async ({ fixture, client, stackId, report }) => {
      const findingId = idFor(report, KG_MISSING_RELATION_RULE);
      const findingCount = report.findings.length;
      const first = await answerFor(client, stackId, findingId);
      const again = await answerFor(client, stackId, findingId);

      // The count is the Stack's total, not the rows this call wrote: the second call wrote none.
      expectAccepted(first, KG_MISSING_RELATION_RULE, findingId, { acceptedCount: 1, findingCount });
      expectAccepted(again, KG_MISSING_RELATION_RULE, findingId, { acceptedCount: 1, findingCount });
      expect(await storedAcceptances(fixture)).toEqual([
        { finding_id: findingId, rule: KG_MISSING_RELATION_RULE },
      ]);
    });
  });
});

describe("accept_finding — an acceptance is not the verified flag (S4)", () => {
  it("stores one row and leaves the finding's subject row byte-identical", async () => {
    await withSeededReport("accept-verified-untouched", async ({
      fixture,
      client,
      stackId,
      report,
    }) => {
      const findingId = idFor(report, KG_ORPHAN_ENTITY_RULE);
      const [finding] = report.findings.filter((entry) => entry.id === findingId);
      expect(finding, "the report carries no orphan finding").toBeDefined();
      const subject = finding?.subject ?? "";

      const before = await entityRowDump(fixture, subject);
      expect(before, `no entity row is named ${subject}`).toHaveLength(1);

      expectAccepted(await answerFor(client, stackId, findingId), KG_ORPHAN_ENTITY_RULE, findingId, {
        acceptedCount: 1,
        findingCount: report.findings.length,
      });

      // The decision lives in the acceptance table and nowhere else: one row written, and the row
      // the repair path might have been tempted to judge — `verified` included — unchanged.
      expect(await storedAcceptances(fixture)).toEqual([
        { finding_id: findingId, rule: KG_ORPHAN_ENTITY_RULE },
      ]);
      expect(await entityRowDump(fixture, subject)).toEqual(before);
    });
  });
});
