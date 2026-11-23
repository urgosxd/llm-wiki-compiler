/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-flow-http.test.ts
 * @description S0, S4 and S8 of `odd/tasks/flow-surface-parity.md`: the graph dimension's lint and its
 * finding acceptance, reachable over HTTP with the SAME semantics the MCP tools answer with.
 *
 * ## What these cases are for
 *
 * S0 (the human's requirement, verbatim in the feature document) asks for the whole flow "vía api y
 * también vía mcp". Two of those operations had no HTTP route at all: `POST /stacks/:stackId/lint`
 * (the graph lint, whose only transport was the `lint_kg` tool) and
 * `POST /stacks/:stackId/findings/:findingId/accept` (the acceptance write, whose only transport was
 * the `accept_finding` tool). A route that exists is not yet a route that tells the truth, which is
 * S4's point, so the interesting assertions here are not "200 arrived" but WHICH ANSWER arrived.
 *
 * ## Why the twin comparison is an equality against the real tool
 *
 * Every well-formed acceptance case compares the HTTP body with `payloadOf` of the very tool result
 * the MCP transport delivers for the same arguments, on the same Stack. A hand-written expectation
 * beside a hand-written route would be two opinions about one payload; equality against the tool is
 * one opinion, and it fails the day either side drifts.
 *
 * ## Why a refusal and an argument error are pinned in BOTH directions, side by side
 *
 * `accept_finding` answers a well-formed request it cannot accept with a JSON payload and `isError`
 * unset, and answers an argument it cannot build a request from with `errorResult`. Over HTTP that
 * becomes 200 and 422 respectively, and the failure S4 names is the two being SWAPPED: a refusal
 * reported as a 4xx/5xx tells a caller its request was malformed, and an argument error reported as
 * a 200 tells it a decision was recorded. So one case asks for both in the same body and asserts
 * each status AND that the other's marker is absent from the body it did not expect.
 *
 * ## Why the payload stays unwrapped
 *
 * The MCP transport needs a `{content: [{type: "text", text}]}` envelope; HTTP does not. The body
 * IS the payload object — `findings`/`verdict`/`axes` for the lint, the seven-key acceptance answer
 * for the write — so a client that reads one transport already knows how to read the other.
 */
import { describe, expect, it } from "vitest";
import express from "express";
import type { Express } from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper } from "../db.js";
import type { Database } from "../db.js";
import { acceptFinding } from "../mcp/accept-finding.js";
import { lintKg } from "../mcp/lint-kg.js";
import { payloadOf } from "../mcp-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

/** A well-formed Stack id that names no row. */
const ABSENT_STACK = "00000000-0000-4000-8000-000000000000";

/** A well-formed id `deriveFindingId` could emit, which no finding of any fixture carries. */
const ABSENT_FINDING = "kgf:0000000000000000";

/** A value the store's own `isFindingId` refuses, so the surface refuses it by name. */
const MALFORMED_FINDING = "not-a-finding-id";

/**
 * The declaration the fixture stores: `SYSTEM` is not among the declared entity types.
 *
 * Spelled with a relationship type and one declared pair because `validateOntology` refuses a
 * declaration whose type lists are present but empty — the lint cannot judge a graph against a
 * declaration it cannot read, and it throws rather than reporting a clean graph it never compared.
 */
const ONTOLOGY = {
  entityTypes: ["COMPANY", "PERSON"],
  relationshipTypes: ["EMPLOYS"],
  relationships: [{ type: "EMPLOYS", domains: ["COMPANY"], ranges: ["PERSON"] }],
};

/** The three keys the graph lint's payload has, in the order `lintKgStack` composes them. */
const LINT_KEYS = ["findings", "verdict", "axes"] as const;

/** The seven keys every acceptance answer carries, in the order its payload declares them. */
const ACCEPTANCE_KEYS = [
  "outcome",
  "findingId",
  "rule",
  "reason",
  "findingCount",
  "acceptedCount",
  "message",
] as const;

/** One served finding, narrowed to what a client reads out of a report. */
interface ServedFinding {
  readonly id: string;
  readonly rule: string;
}

/** The graph lint payload as these cases read it. */
interface Report {
  readonly findings: readonly ServedFinding[];
  readonly verdict: unknown;
  readonly axes: readonly unknown[];
}

/** The acceptance answer as these cases read it — one shape for both outcomes. */
interface Answer {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/**
 * The `/stacks` router exactly as the app mounts it, on the fixture's own database.
 *
 * No API key is configured, so the router's own middleware is the fail-open one every deployment
 * without a key runs: the auth guard is the sibling routes' guard, not a second one.
 *
 * @param database - The handle the request transactions are opened on.
 * @returns An Express app serving the router at `/stacks`.
 */
function appFor(database: Database): Express {
  const app = express();
  app.use(express.json());
  app.use(
    "/stacks",
    createStacksRouter({
      wrap: createRequestTransactionWrapper(database),
      apiKey: createRequireApiKey(parseConfig({})),
    }),
  );
  return app;
}

/**
 * Store a graph that fires at least one rule: one entity of an undeclared type, joined to nothing.
 *
 * The report is asked for its ids rather than being told one, which is S3's constraint restated as
 * a test: a hex constant here would be a claim no reader could check and would keep passing after
 * the derivation changed.
 *
 * @param fixture - The Stack the rows land on.
 */
async function seedFindings(fixture: KgAxisFixture): Promise<void> {
  await fixture.ontology(ONTOLOGY);
  await fixture.entities([{ name: "Ledger", type: "SYSTEM" }]);
}

/** The Stack's report, read over HTTP — the route's own answer, not the tool's. */
async function reportOverHttp(app: Express, stackId: string): Promise<Report> {
  const response = await request(app).post(`/stacks/${stackId}/lint`);
  expect(response.status).toBe(200);
  return response.body as Report;
}

/** Make sure the report carries a finding, so a case never accepts a phantom id. */
function firstFinding(report: Report): ServedFinding {
  const [first] = report.findings;
  expect(first, "the fixture's report carries no finding").toBeDefined();
  if (first === undefined) throw new Error("the fixture's report carries no finding");
  return first;
}

/**
 * Ask the real tool the same question the route was asked.
 *
 * @param stackId - The Stack the request names.
 * @param findingId - The finding the request names.
 * @param database - The handle the tool reads and writes through.
 * @returns The tool's payload, which the HTTP body must equal.
 */
async function toolAnswer(
  stackId: string,
  findingId: string,
  database: Database,
): Promise<Answer> {
  return payloadOf(
    await acceptFinding({ stackId, findingId }, { database }),
  ) as Answer;
}

describe("POST /stacks/:stackId/lint — the graph lint over HTTP", () => {
  it("answers the payload lint_kg answers, unwrapped, on the same rows", async () => {
    await withKgAxisFixture("flow-http-lint", async (fixture) => {
      await seedFindings(fixture);
      const app = appFor(fixture.db);
      const response = await request(app).post(`/stacks/${fixture.stackId}/lint`);
      expect(response.status).toBe(200);
      // The body IS the payload: one object, three keys, no `{content: [...]}` envelope.
      expect(Object.keys(response.body as Record<string, unknown>)).toEqual([...LINT_KEYS]);
      const twin = payloadOf(await lintKg({ stackId: fixture.stackId }, { database: fixture.db }));
      expect(response.body).toEqual(twin);
      expect((response.body as Report).findings.length).toBeGreaterThan(0);
    });
  });

  it("answers 404 for a Stack no row carries, in the sibling routes' own wording", async () => {
    await withKgAxisFixture("flow-http-lint-absent", async (fixture) => {
      const app = appFor(fixture.db);
      const response = await request(app).post(`/stacks/${ABSENT_STACK}/lint`);
      // The SENTENCE THE TOOL ANSWERS, `Stack '<id>' not found`, quotes included: this route and
      // `lint_kg` refuse one condition in one wording, and the answer is never the empty report that
      // would read as "this Stack has nothing wrong with it". Pinned exactly — a shape that passed
      // both spellings would let the twin drift again.
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ detail: `Stack '${ABSENT_STACK}' not found` });
    });
  });

  it("answers 422 on the path axis for a Stack id that is not a UUID", async () => {
    await withKgAxisFixture("flow-http-lint-malformed", async (fixture) => {
      const app = appFor(fixture.db);
      const response = await request(app).post("/stacks/not-a-stack/lint");
      expect(response.status).toBe(422);
      const detail = (response.body as { detail: readonly { loc: unknown }[] }).detail;
      expect(detail[0]?.loc).toEqual(["path", "stackId"]);
    });
  });
});

describe("POST /stacks/:stackId/findings/:findingId/accept — the S4 wire", () => {
  it("records an acceptance and answers 200 with the accepted payload", async () => {
    await withKgAxisFixture("flow-http-accept", async (fixture) => {
      await seedFindings(fixture);
      const app = appFor(fixture.db);
      const report = await reportOverHttp(app, fixture.stackId);
      const finding = firstFinding(report);
      const response = await request(app).post(
        `/stacks/${fixture.stackId}/findings/${finding.id}/accept`,
      );
      expect(response.status).toBe(200);
      const answer = response.body as Answer;
      expect(Object.keys(response.body as Record<string, unknown>)).toEqual([...ACCEPTANCE_KEYS]);
      expect(answer.outcome).toBe("accepted");
      expect(answer.reason).toBe("accepted");
      expect(answer.findingId).toBe(finding.id);
      expect(answer.rule).toBe(finding.rule);
      expect(answer.acceptedCount).toBe(1);
      expect(answer.findingCount).toBe(report.findings.length);
      // The decision is durable, and it is the row — read from the table, never through the store.
      const stored = await fixture.client<{ finding_id: string }[]>`
        select finding_id from kg_finding_acceptances where stack_id = ${fixture.stackId}`;
      expect(stored.map((row) => row.finding_id)).toEqual([finding.id]);
    });
  });

});

describe("POST /stacks/:stackId/findings/:findingId/accept — refusals survive the wire", () => {
  it("answers a business refusal with 200 and the tool's own body, and writes nothing", async () => {
    await withKgAxisFixture("flow-http-accept-not-found", async (fixture) => {
      await seedFindings(fixture);
      const app = appFor(fixture.db);
      const response = await request(app).post(
        `/stacks/${fixture.stackId}/findings/${ABSENT_FINDING}/accept`,
      );
      expect(response.status).toBe(200);
      const twin = await toolAnswer(fixture.stackId, ABSENT_FINDING, fixture.db);
      expect(response.body).toEqual(twin);
      expect((response.body as Answer).reason).toBe("finding_not_found");
      expect((response.body as Answer).acceptedCount).toBe(0);
      const stored = await fixture.client<{ total: number }[]>`
        select count(*)::int as total from kg_finding_acceptances
        where stack_id = ${fixture.stackId}`;
      expect(stored[0]?.total).toBe(0);
    });
  });

  it("answers a malformed finding id with 200 and the tool's own body", async () => {
    await withKgAxisFixture("flow-http-accept-malformed", async (fixture) => {
      await seedFindings(fixture);
      const app = appFor(fixture.db);
      const response = await request(app).post(
        `/stacks/${fixture.stackId}/findings/${MALFORMED_FINDING}/accept`,
      );
      expect(response.status).toBe(200);
      expect(response.body).toEqual(
        await toolAnswer(fixture.stackId, MALFORMED_FINDING, fixture.db),
      );
      expect((response.body as Answer).reason).toBe(`malformed_finding_id:${MALFORMED_FINDING}`);
    });
  });

});

describe("POST /stacks/:stackId/findings/:findingId/accept — one status per outcome", () => {
  it("answers a Stack no row carries exactly as the tool does, without inventing a 404", async () => {
    await withKgAxisFixture("flow-http-accept-absent-stack", async (fixture) => {
      const app = appFor(fixture.db);
      const response = await request(app).post(
        `/stacks/${ABSENT_STACK}/findings/${ABSENT_FINDING}/accept`,
      );
      // The tool answers this well-formed request with a refusal, so the route must too: a 404
      // here would be the transport disagreeing with the twin about the same arguments.
      expect(response.status).toBe(200);
      expect(response.body).toEqual(await toolAnswer(ABSENT_STACK, ABSENT_FINDING, fixture.db));
      expect((response.body as Answer).outcome).toBe("refused");
    });
  });

  it("keeps the two directions apart: a refusal is 200, an argument error is 422", async () => {
    await withKgAxisFixture("flow-http-directions", async (fixture) => {
      await seedFindings(fixture);
      const app = appFor(fixture.db);
      const refusal = await request(app).post(
        `/stacks/${fixture.stackId}/findings/${ABSENT_FINDING}/accept`,
      );
      // A present-but-blank id is an ARGUMENT error: the request named no finding at all, so no
      // question about a report was ever asked. The route refuses it before the domain is consulted.
      const argument = await request(app).post(`/stacks/${fixture.stackId}/findings/%20/accept`);
      expect(refusal.status).toBe(200);
      expect(argument.status).toBe(422);
      // Each body carries ONLY its own marker: a refusal is never a validation envelope, and a
      // validation failure never carries an outcome that reads like a recorded decision.
      expect(refusal.body).not.toHaveProperty("detail");
      expect(argument.body).not.toHaveProperty("outcome");
      const detail = (argument.body as { detail: readonly Record<string, unknown>[] }).detail;
      // The exact FastAPI body for this constraint: a pattern mismatch on the PATH axis, naming
      // the parameter, the offending value and the constraint in `ctx`.
      expect(detail[0]).toEqual({
        type: "string_pattern_mismatch",
        loc: ["path", "findingId"],
        msg: "String should match pattern '\\S'",
        input: " ",
        ctx: { pattern: "\\S" },
      });
    });
  });
});
