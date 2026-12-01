/**
 * @file packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts
 * @description S9: the KG lint the health report composes is reachable as an MCP tool, and the
 * tool answers with THAT lint — not with a second composition of its own.
 *
 * ## Why the expected value is computed from `lintKgStack` and not written out here
 *
 * The claim under test is sameness: the tool serves what the aggregate entry point composes. A
 * hand-written expectation would pin a second copy of nine axis ids and a finding list, and the
 * day the lint gained an axis the copy would keep passing while the tool served a stale report.
 * So the fixture is read twice through two surfaces — the entry point, and the tool an MCP client
 * calls — and the two answers are compared. `lintKgStack`'s own suite pins its content; this one
 * pins that the tool carries it.
 *
 * ## Why the assertion goes through a real client
 *
 * `callTool` is a function a test can call directly, and a tool registered in no `tools/list`
 * would still pass that way. An agent reaches a tool by reading the inventory the server
 * advertises, so the case drives the SDK's own client over the in-memory transport: the tool has
 * to be listed AND answer.
 *
 * ## Why the fixture holds one orphan entity
 *
 * An empty Stack would make "the tool returned the composition" true of an empty answer. One
 * entity nothing links gives A5 exactly one finding to report, so the finding list is non-empty
 * and its content is checked, not merely its length.
 *
 * ## Why the expected finding's id is derived instead of written out
 *
 * S24 makes the id a function of the finding's own content, so a hex constant copied into this
 * file would be a claim a reader cannot verify and would keep passing after the derivation
 * changed. The expectation is therefore computed from the finding's content through the one
 * derivation the package has (`core/lint/finding-id.ts`), and this case pins the part that is its
 * own: the tool serves the id the report carries. The derivation itself, against `node:crypto`
 * over the canonical array, is pinned in `core/lint/finding-id.test.ts`.
 *
 * ## Why the second run is the headline case (S6, S5)
 *
 * "Accepting a finding makes it stop being reported" is only true if a SECOND run says so, so the
 * central case here runs the lint twice over one Stack and reads both answers: run 1 reports two
 * findings of ONE rule, one of the two is accepted through `accept_finding`, and run 2 must report
 * the sibling while staying silent about the accepted one. The sibling is the whole point — an
 * acceptance that silenced the RULE would pass a case that only checked "the accepted id is
 * gone", and that is the bug S6 names.
 *
 * Two more properties are pinned where they can be observed, not merely promised: the payload's
 * `verdict` is the FILTERED set's decision, and the `lint_kg` pass writes no row and takes no
 * advisory lock (S5). The `verdict` half is pinned twice on purpose: `kg.relationship-cycle`
 * (`core/lint/graph-cycles.ts`) declares `MEDIUM` since `odd/tasks/kg-cycle-tier.md` (S3), so no
 * shipped rule declares `HIGH` today and no fixture can move the real report's decision through a
 * rule; the two threat shapes are therefore pinned through {@link withoutAcceptedFindings}, the
 * function the tool calls, with an explicit `threat` write on a finding that declares none — and the
 * fixture-level assertion pins that the wire carries the tier a rule DOES declare.

 * The axes pin lives beside this suite in `lint-kg-unrefolded.test.ts`: the declaration, the
 * complement it has to equal and the byte-identical record it promises are one story, and this
 * file is already at its line budget.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { lintVerdict } from "@repo/foundation";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import { deriveFindingId, stampFindingIds } from "../core/lint/finding-id.js";
import type { KgFinding, KgIdentifiedFinding } from "../core/lint/findings.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../core/rdf/rules.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl, newStack } from "../schema-open-classification-harness.js";
import {
  SERVICE_ROWS,
  serviceCycle,
  withKgAxisFixture,
} from "../testing/kg-axis-suite.js";
import { withClient } from "../testing/per-run-database.js";
import { withoutAcceptedFindings, type AcceptedFilteredReport } from "./lint-kg.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "lint-kg-test-client";

/** The relationship type the acyclic-declaration case calls acyclic; every edge of it carries it. */
const CYCLE_TYPE = "DEPENDS_ON";

/** The declaration the cycle case stores: one entity type, one relationship type, declared acyclic. */
const ACYCLIC_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [CYCLE_TYPE],
  acyclicRelationshipTypes: [CYCLE_TYPE],
};

/** The one rule a Stack holding one unlinked entity can produce, and the words it emits. */
const ORPHAN_FINDING = {
  rule: "kg.orphan-entity",
  severity: "info",
  tier: "deterministic",
  // The tier the rule DECLARES (`rule-catalog.ts`): an observation about the corpus, so `LOW`.
  threat: "LOW",
  class: "entity",
  subject: "Ledger",
  message: 'entity "Ledger" has no relationship in this index',
  engine: "deterministic",
  assumption: "closed-world",
} as const;

/** One served finding, narrowed to the fields these cases read. */
interface ServedFinding {
  readonly id: string;
  readonly rule: string;
  readonly subject: string;
  readonly message: string;
  /** The tier the rule declared, when it declared one; absent means "the default for my severity". */
  readonly threat?: string;
}

/** One served axis, narrowed to the fields these cases read. */
interface ServedAxis {
  readonly axis: string;
  readonly state: string;
  readonly count: number;
  readonly items: readonly { readonly id: string }[];
}

/** The lint's own answer, as the tool is expected to carry it. */
interface LintPayload {
  readonly findings: readonly ServedFinding[];
  readonly verdict: {
    readonly decision: string;
    readonly causes: readonly ServedFinding[];
  };
  readonly axes: readonly ServedAxis[];
}

/**
 * The one finding a Stack holding one unlinked entity produces, with the id its content earns.
 *
 * @param stackId - The Stack the report was composed for, which the id is derived with.
 * @returns The expected finding, exactly as `lint_kg` is expected to serve it.
 */
function orphanFindingWithId(stackId: string): unknown {
  return { ...ORPHAN_FINDING, id: deriveFindingId(stackId, ORPHAN_FINDING, 0) };
}

/** One Stack holding a single entity no relationship touches. */
async function stackWithOneOrphan(client: Sql, slug: string): Promise<string> {
  const stackId = await newStack(client, slug);
  await client`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, 'Ledger', 'SYSTEM')`;
  return stackId;
}

/**
 * One Stack holding TWO entities no relationship touches, so A5 fires twice on two subjects.
 *
 * Two findings of one rule is what makes S6's sibling assertion possible at all: with one finding
 * per rule, "the accepted one is gone" and "the rule was silenced" are the same observation.
 * `Beacon` sorts before `Ledger`, which is the order the report serves them in.
 *
 * @param client - The per-run connection the rows are written through.
 * @param slug - The Stack's own name, unique per case.
 * @returns The Stack id.
 */
async function stackWithTwoOrphans(client: Sql, slug: string): Promise<string> {
  const stackId = await newStack(client, slug);
  await client`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, 'Beacon', 'SYSTEM'), (${stackId}, 'Ledger', 'SYSTEM')`;
  return stackId;
}

/** The `lint_kg` report for one Stack, read through the surface an agent would use. */
async function reportOf(client: Client, stackId: string): Promise<LintPayload> {
  return payloadOf(await client.callTool({ name: "lint_kg", arguments: { stackId } })) as LintPayload;
}

/**
 * The `lint_kg` answer over the rows the cycle detector reads: a declaration that calls a type
 * acyclic, and the edges that close a cycle in it.
 *
 * The rows are stored instead of a finding being hand-written because `threat` has to survive the
 * whole composition — the detector's literal, the id stamp, the aggregate entry point and the
 * tool's own serialisation — rather than a fixture. They go through the fixture's own `build`, the
 * one operation that stores a declaration and its rows in the order the foreign keys require.
 *
 * @param name - The fixture Stack's name; unique per case.
 * @returns The payload the tool served, narrowed to the fields these cases read.
 */
async function cycleThreatPayload(name: string): Promise<LintPayload> {
  const answer = await withKgAxisFixture(name, async (fixture) => {
    await fixture.build({
      ontology: ACYCLIC_ONTOLOGY,
      entities: SERVICE_ROWS,
      relationships: serviceCycle(CYCLE_TYPE),
    });
    const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
    try {
      return await mcp.client.callTool({
        name: "lint_kg",
        arguments: { stackId: fixture.stackId },
      });
    } finally {
      await mcp.close();
    }
  });
  return payloadOf(answer) as LintPayload;
}

/** What one `accept_finding` answer says, narrowed to the fields these cases read. */
interface AcceptAnswer {
  readonly outcome?: string;
  readonly acceptedCount?: number;
  readonly findingCount?: number;
}

/**
 * Ask `accept_finding` for one finding's acceptance, through the surface that writes the store.
 *
 * One helper instead of the call spelled inline per case: the acceptance is a step in a longer
 * story (run 1, the decision, run 2), and a reader should see that story rather than six lines of
 * argument marshalling in the middle of it.
 *
 * @param client - The connected client the tool is called through.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The live id the report served.
 * @returns The answer's payload.
 */
async function acceptVia(
  client: Client,
  stackId: string,
  findingId: string,
): Promise<AcceptAnswer> {
  const answer = await client.callTool({
    name: "accept_finding",
    arguments: { stackId, findingId },
  });
  return payloadOf(answer) as AcceptAnswer;
}

/** A well-formed Stack id no fixture created, so the lookup resolves nothing. */
const UNRESOLVED_STACK = "3f1a6c2e-8a1b-4c5d-9e7f-0a1b2c3d4e5f";

/** How many acceptance rows one Stack holds, read straight from the table. */
async function acceptanceRows(client: Sql, stackId: string): Promise<number> {
  const rows = await client<{ n: number }[]>`
    select count(*)::int as n from kg_finding_acceptances where stack_id = ${stackId}`;
  return rows[0]?.n ?? 0;
}

/**
 * How many advisory locks THIS database holds right now, of any key and any scope.
 *
 * Filtered to this database because `pg_locks` is cluster-wide, and left unfiltered by key on
 * purpose: a lock this pass leaked would be some key's leak, and the per-run database belongs to
 * this process alone, so zero is the honest reading of "the report took nothing".
 *
 * @param client - The per-run connection the probe reads through.
 * @returns The count of advisory locks granted in the current database.
 */
async function advisoryLockCount(client: Sql): Promise<number> {
  const rows = await client<{ n: number }[]>`
    select count(*)::int as n
      from pg_locks l
      join pg_database d on d.oid = l.database
     where l.locktype = 'advisory' and d.datname = current_database()`;
  return rows[0]?.n ?? 0;
}

/**
 * One orphan finding as a fixture can spell it, with a threat its own rule does not declare.
 *
 * `severity: "error"` reads the non-blocking `LOW` threat through the foundation's default table,
 * so only an explicit `"HIGH"` reaches the blocking tier — and the fixture reaches it precisely
 * because `kg.orphan-entity` declares no threat of its own and NO shipped rule declares `HIGH`
 * since `kg.relationship-cycle` was demoted to `MEDIUM` (`odd/tasks/kg-cycle-tier.md`, S3). The
 * verdict branch below is therefore exercised by an explicit write on a synthetic finding, which is
 * the only way left to reach it: a rule-earned `HIGH` does not exist in this tree.
 *
 * @param subject - The entity name the finding is about.
 * @param threat - The blocking tier, when the case needs one.
 * @returns The finding content, with no id — {@link stampFindingIds} stamps those.
 */
function orphan(subject: string, threat?: "HIGH"): KgFinding {
  return {
    rule: ORPHAN_FINDING.rule,
    severity: "error",
    tier: "deterministic",
    class: "entity",
    subject,
    message: `entity "${subject}" has no relationship in this index`,
    engine: "deterministic",
    assumption: "closed-world",
    ...(threat === undefined ? {} : { threat }),
  };
}

describe("lint_kg — the MCP twin of the KG lint, as advertised", () => {
  it("advertises the tool with the report-only description it can be held to", async () => {
    const { client, close } = await connectMcpClient({}, CLIENT_NAME);
    try {
      const listed = (await client.listTools()).tools;
      const tool = listed.find((candidate) => candidate.name === "lint_kg");
      expect(tool).toBeDefined();
      // The two claims S9a and L2 require the wording to make, because a client that reads no
      // further must not read this as a repair command or as a model-backed analysis.
      expect(tool?.description).toContain("No LLM call, and nothing is written.");
      expect(tool?.inputSchema.required).toEqual(["stackId"]);
      // The payload gained a verdict and a finding may now carry a threat, so the sentence a client
      // reads first has to say so — and has to say the two halves that keep it honest: the verdict
      // decides nothing in this dimension, and the blocking tier has NO producer on this branch,
      // because the one rule that used to declare `HIGH` reports its cycle at `MEDIUM`. A
      // description still claiming a producer would advertise a refusal no shipped rule can reach.
      expect(tool?.description).toContain("a verdict");
      expect(tool?.description).toContain("computed and not enforced");
      expect(tool?.description).toContain("No rule produces HIGH today: kg.relationship-cycle");
      // The cycle record is no longer an unconditional refusal, so the description has to state the
      // condition: a client that read "no type is declared acyclic" as permanent would skip an axis
      // the Stack's own declaration makes measurable (S1).
      expect(tool?.description).toContain(
        "refuses only while the ontology declares no acyclic relationship type",
      );
    } finally {
      await close();
    }
  });
});

describe("lint_kg — the findings and axes it answers with", () => {
  it("returns the findings the lint composed and the nine axis ids it composes them with", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await stackWithOneOrphan(client, "mcp-lint-kg");
      const database = createDatabase(client);
      const expected = await lintKgStack(database, stackId);

      const mcp = await connectMcpClient({ database }, CLIENT_NAME);
      try {
        const answer = await mcp.client.callTool({
          name: "lint_kg",
          arguments: { stackId },
        });
        const payload = payloadOf(answer) as LintPayload;

        expect(payload.findings).toEqual([orphanFindingWithId(stackId)]);
        expect(payload.findings).toEqual(expected.findings);
        expect(expected.axes).toHaveLength(9);
        expect(payload.axes.map((axis) => axis.axis)).toEqual(
          expected.axes.map((axis) => axis.axis),
        );
      } finally {
        await mcp.close();
      }
    });
  });

  it("refuses a call that names no Stack, in the wording every graph tool uses", async () => {
    const { client, close } = await connectMcpClient({}, CLIENT_NAME);
    try {
      const answer = await client.callTool({ name: "lint_kg", arguments: {} });
      expect(textOf(answer)).toBe("Error: 'stackId' must be provided.");
      expect(answer.isError).toBe(true);
    } finally {
      await close();
    }
  });
});

describe("lint_kg — the tier a rule declares reaches the payload (S2)", () => {
  it("serves the MEDIUM threat of kg.relationship-cycle over real rows, and the decision it allows", async () => {
    const payload = await cycleThreatPayload("mcp-lint-kg-threat");

    const cycle = payload.findings.find((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE);
    expect(cycle).toBeDefined();
    // The tier the payload serves IS the tier the rule wrote, not the default its severity implies.
    // Those two coincide at `MEDIUM` today, so the assertion keeps its discriminating power through
    // PRESENCE: a rule that declares no threat serves a finding with no `threat` key at all — the
    // orphan cases below assert exactly such a shape — and a payload that dropped the field would
    // answer `undefined` here.
    expect(Object.hasOwn(cycle ?? {}, "threat")).toBe(true);
    expect(cycle?.threat).toBe("MEDIUM");
    // And the verdict beside the list is the decision that tier allows: a cycle anymore refuses
    // nothing, and the pair a client reads now says the finding is reported and admitted.
    expect(payload.verdict.decision).toBe("proceed");
    expect(payload.verdict.causes).toEqual([]);
  });
});

describe("lint_kg — a Stack id nothing holds is refused, never reported clean (S4)", () => {
  it("refuses it in graph_health's words, and keeps reporting for a Stack that exists", async () => {
    // S4: the HTTP twin answers 404 for an id nothing holds. A tool that answered the normal
    // empty report instead told a client the graph is healthy when the Stack does not exist —
    // and `isError` unset is what makes that lie indistinguishable from a clean lint.
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await stackWithOneOrphan(client, "mcp-lint-kg-unresolvable");
      const database = createDatabase(client);
      const mcp = await connectMcpClient({ database }, CLIENT_NAME);
      try {
        const unknown = await mcp.client.callTool({
          name: "lint_kg",
          arguments: { stackId: UNRESOLVED_STACK },
        });
        expect(unknown.isError).toBe(true);
        // graph_health's own sentence, and the route's: one wording for one refusal.
        expect(textOf(unknown)).toBe(`Error: Stack '${UNRESOLVED_STACK}' not found`);

        // The other half: the refusal is not blanket, so a Stack that exists still reports.
        const known = await mcp.client.callTool({
          name: "lint_kg",
          arguments: { stackId },
        });
        expect(known.isError).toBeUndefined();
        expect((payloadOf(known) as LintPayload).findings).toEqual([
          orphanFindingWithId(stackId),
        ]);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("lint_kg — a Stack's acceptances take its findings out of the report (S6)", () => {
  it("reports both findings of one rule, then the sibling alone once the other is accepted", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await stackWithTwoOrphans(client, "lint-kg-second-run");
      const database = createDatabase(client);
      const mcp = await connectMcpClient({ database }, CLIENT_NAME);
      try {
        // RUN 1 — one rule speaking twice, over two subjects.
        const run1 = await reportOf(mcp.client, stackId);
        expect(run1.findings.map((finding) => finding.rule)).toEqual([
          "kg.orphan-entity",
          "kg.orphan-entity",
        ]);
        expect(run1.findings.map((finding) => finding.subject)).toEqual(["Beacon", "Ledger"]);
        expect(run1.verdict).toEqual({ decision: "proceed", causes: [] });

        const accepted = run1.findings.find((finding) => finding.subject === "Ledger")?.id ?? "";
        const sibling = run1.findings.find((finding) => finding.subject === "Beacon")?.id ?? "";
        expect(accepted).not.toBe(sibling);

        // THE ACCEPTANCE — one of the two, through the surface that writes the store.
        const answer = await acceptVia(mcp.client, stackId, accepted);
        expect(answer.outcome).toBe("accepted");
        expect(answer.acceptedCount).toBe(1);
        // The writer recomputes the report itself, unfiltered, so accepting never shrinks it (S3).
        expect(answer.findingCount).toBe(2);

        // RUN 2 — the accepted finding is gone, and its SIBLING of the same rule is not.
        const run2 = await reportOf(mcp.client, stackId);
        expect(run2.findings.map((finding) => finding.id)).toEqual([sibling]);
        expect(run2.findings.some((finding) => finding.id === accepted)).toBe(false);
        // The rule still speaks. An acceptance that silenced `kg.orphan-entity` would satisfy the
        // assertion above and fail this one — and that is the bug S6 names, not a feature.
        expect(run2.findings.map((finding) => finding.rule)).toContain("kg.orphan-entity");
        // The decision beside the list agrees: `proceed` over what is still reported. `HIGH` is an
        // explicit `threat` write — no shipped rule declares it since `kg.relationship-cycle` was
        // demoted to `MEDIUM` (`odd/tasks/kg-cycle-tier.md`, S3) — so these orphans, which declare
        // none, read `proceed` in both runs and cannot move; the shapes that move it are pinned
        // through `withoutAcceptedFindings` itself.
        expect(run2.verdict).toEqual({ decision: "proceed", causes: [] });

        // And the axes agree with the findings they sit beside: A5 counts what is still reported,
        // with the accepted subject gone from its items.
        const orphans = run2.axes.find((axis) => axis.axis === "A5-orphan-entity");
        expect(orphans?.count).toBe(1);
        expect(orphans?.items.map((item) => item.id)).toEqual(["Beacon"]);
        // The record set and its order are still the aggregate's, not a second composition.
        expect(run2.axes.map((axis) => axis.axis)).toEqual(run1.axes.map((axis) => axis.axis));
      } finally {
        await mcp.close();
      }
    });
  });
});

/**
 * The report a Stack sees once every finding of `subject` is accepted.
 *
 * Both verdict cases below accept the SAME subject out of a hand-built list and differ only in what
 * they then assert, so the acceptance is written once: a second copy would be a second spelling of
 * the filter those cases exist to pin, and a filter that drifted in one of them would leave the
 * other agreeing with itself.
 *
 * @param findings - The stamped findings the report is composed over.
 * @param subject - The finding subject whose ids a caller accepted.
 * @returns The surviving findings, and the verdict they decide.
 */
function reportAccepting(
  findings: readonly KgIdentifiedFinding[],
  subject: string,
): AcceptedFilteredReport {
  const accepted = new Set(
    findings.filter((finding) => finding.subject === subject).map((finding) => finding.id),
  );
  return withoutAcceptedFindings(findings, accepted);
}

/**
 * Assert that two Stacks report the SAME finding content under DIFFERENT ids, and answer both ids.
 *
 * An entity name is unique inside one Stack and nowhere else, so two Stacks holding one identically
 * named unlinked entity produce two findings whose rule, subject and message are equal. Only the id
 * tells them apart, which is what makes this pair the fixture for S1's question: a decision that
 * reached beyond its own Stack is a decision this pair would show.
 *
 * @param runA - The report of the Stack that will accept its finding.
 * @param runB - The report of the Stack that will not.
 * @returns The id each report holds, in that order.
 */
function expectOneFindingEach(
  runA: LintPayload,
  runB: LintPayload,
): readonly [string, string] {
  expect(runA.findings).toHaveLength(1);
  expect(runB.findings).toHaveLength(1);
  const [first] = runA.findings;
  const [second] = runB.findings;
  if (first === undefined || second === undefined) throw new Error("a report holds no finding");
  expect(first.subject).toBe(second.subject);
  expect(first.message).toBe(second.message);
  expect(first.id).not.toBe(second.id);
  return [first.id, second.id];
}

describe("lint_kg — the verdict is the FILTERED set's decision (S6)", () => {
  /** The Stack the hand-built findings are stamped for; any canonical id reads the same. */
  const STACK = "20efd96a-f6e1-4994-8812-65113f8db4db";

  it("answers `proceed` when the only HIGH finding is the one the Stack accepted", () => {
    const findings = stampFindingIds(STACK, [orphan("Beacon"), orphan("Ledger", "HIGH")]);
    // The decision a report that filtered the LIST and kept the unfiltered verdict would serve:
    // `review`, with a cause the caller can no longer see in the list beside it.
    expect(lintVerdict(findings).decision).toBe("review");

    const report = reportAccepting(findings, "Ledger");

    expect(report.findings.map((finding) => finding.subject)).toEqual(["Beacon"]);
    expect(report.verdict).toEqual({ decision: "proceed", causes: [] });
  });

  it("keeps `review`, naming the sibling, when both findings carry HIGH", () => {
    const findings = stampFindingIds(STACK, [orphan("Beacon", "HIGH"), orphan("Ledger", "HIGH")]);

    const report = reportAccepting(findings, "Ledger");

    expect(report.verdict.decision).toBe("review");
    expect(report.verdict.causes.map((cause) => cause.subject)).toEqual(["Beacon"]);
  });
});

describe("lint_kg — one Stack's acceptance does not silence another Stack (S1)", () => {
  it("keeps reporting Stack B's own finding after Stack A accepted the same content", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackA = await stackWithOneOrphan(client, "lint-kg-accept-stack-a");
      const stackB = await stackWithOneOrphan(client, "lint-kg-accept-stack-b");
      const database = createDatabase(client);
      const mcp = await connectMcpClient({ database }, CLIENT_NAME);
      try {
        const [acceptedInA, reportedInB] = expectOneFindingEach(
          await reportOf(mcp.client, stackA),
          await reportOf(mcp.client, stackB),
        );
        expect((await acceptVia(mcp.client, stackA, acceptedInA)).outcome).toBe("accepted");

        // A is silent about it now, and B still reports its own — the decision is Stack-scoped.
        expect((await reportOf(mcp.client, stackA)).findings).toEqual([]);
        expect((await reportOf(mcp.client, stackB)).findings.map((finding) => finding.id)).toEqual([
          reportedInB,
        ]);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("lint_kg — the pass writes nothing and takes no lock (S5)", () => {
  it("leaves the store's row count and this database's advisory locks unchanged", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await stackWithTwoOrphans(client, "lint-kg-read-only");
      const database = createDatabase(client);
      const mcp = await connectMcpClient({ database }, CLIENT_NAME);
      try {
        // The acceptance has to name a finding the report really carries, or the filtering path
        // would not run at all and the pin would bracket an inert call.
        const run1 = await reportOf(mcp.client, stackId);
        const accepted = run1.findings[0]?.id ?? "";
        await client`
          insert into kg_finding_acceptances (stack_id, finding_id, rule)
          values (${stackId}, ${accepted}, 'kg.orphan-entity')`;
        const rowsBefore = await acceptanceRows(client, stackId);
        expect(rowsBefore).toBe(1);
        expect(await advisoryLockCount(client)).toBe(0);

        const run2 = await reportOf(mcp.client, stackId);

        // Non-vacuity: the filter ran, one finding survives, and the nine axes were measured.
        expect(run2.findings.map((finding) => finding.id)).not.toContain(accepted);
        expect(run2.findings).toHaveLength(1);
        expect(run2.axes).toHaveLength(9);
        // The pin: one more row was not written, and no advisory lock outlived the call.
        expect(await acceptanceRows(client, stackId)).toBe(rowsBefore);
        expect(await advisoryLockCount(client)).toBe(0);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("lint_kg — a Stack that accepted nothing is answered exactly as before (S6)", () => {
  it("serves the aggregate's own serialisation, byte for byte", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await stackWithOneOrphan(client, "lint-kg-no-acceptances");
      const database = createDatabase(client);
      // The payload this tool answered before the acceptances were consulted at all.
      const expected = JSON.stringify(await lintKgStack(database, stackId));

      const mcp = await connectMcpClient({ database }, CLIENT_NAME);
      try {
        const answer = await mcp.client.callTool({ name: "lint_kg", arguments: { stackId } });
        expect(textOf(answer)).toBe(expected);
      } finally {
        await mcp.close();
      }
    });
  });
});
