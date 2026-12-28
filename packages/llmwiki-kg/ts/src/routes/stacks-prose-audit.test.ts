/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-prose-audit.test.ts
 * @description T5 (S2, S3, S5): the explicit backfill audit surface —
 * `POST /stacks/:stackId/contradictions/prose-audit` serves the pass's own summary, audits the
 * WHOLE Stack (the explicit `all` change set), bills once on the first call and 0 calls on a second
 * identical call (one row, `runs` 2, `first_seen_at` kept), answers a clean no-op with the engine
 * off, and answers the named no-op port default for a KG-only deployment.
 *
 * No vendor is called: the JEV socket is answered by the shared transport fixture's fetch stub, and
 * every case cleans the two engine variables and the stub afterwards.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import express from "express";
import type { Express } from "express";
import request from "supertest";

import type {
  ProseCandidate,
  ProseCandidatesPort,
  ProseCandidatesRequest,
} from "@repo/foundation/prose-candidates-port";
import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../db.js";
import type { Database } from "../db.js";
import { registerDocumentRow } from "../core/document-consolidation.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../core/contradiction/contradiction-transport-fixtures.js";
import { choiceAnswer, vendorResponse } from "../core/jev/doubles.js";
import { PROSE_JUDGEMENT_LABELS, PROSE_JUDGEMENT_QUESTION_ID } from "../core/semantic/prose-assess.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

/** The cited source identity the wiki reader reports for the candidate. */
const SOURCE = "prose-audit/notes.md";

/** The one candidate the injected port answers: a cited paragraph on the `policy` page. */
const CANDIDATE: ProseCandidate = {
  pageSlug: "policy",
  pageLine: 7,
  pageSourceIdentity: null,
  claimText: "La regla se cumple.",
  claimHash: proseCandidateClaimHash("La regla se cumple.", "linea uno\nlinea dos"),
  citedFile: "notes.md",
  citation: "notes.md:4-5",
  lineStart: 4,
  lineEnd: 5,
  spanText: "linea uno\nlinea dos",
  citedSourceIdentity: SOURCE,
  contentHash: "h1",
};

/** The four counts of one audit summary, so a case states only what it measures. */
interface Counts {
  readonly candidatesRead: number;
  readonly pairsJudged: number;
  readonly findingsKept: number;
  readonly engineOff: boolean;
}

/** One System One answer over the prose choice question, as the real HTTP client parses it. */
function systemOneAnswer(label: string, confidence: number): Promise<Response> {
  const spread = Object.fromEntries(PROSE_JUDGEMENT_LABELS.map((entry) => [entry, 0.05]));
  const body = vendorResponse({
    [PROSE_JUDGEMENT_QUESTION_ID]: choiceAnswer(label, { ...spread, [label]: confidence }, confidence),
  });
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** A port over `candidates` that records every request it receives. */
function portOf(
  candidates: readonly ProseCandidate[],
  seen: ProseCandidatesRequest[],
): ProseCandidatesPort {
  return {
    read: (request) => {
      seen.push(request);
      return Promise.resolve(candidates);
    },
  };
}

/** The `/stacks` router on the fixture's database handle, with the port injected when given. */
function appFor(database: Database, port?: ProseCandidatesPort): Express {
  const router = createStacksRouter({
    wrap: createRequestTransactionWrapper(database),
    run: createTransactionRunner(database),
    apiKey: createRequireApiKey(parseConfig({})),
    ...(port === undefined ? {} : { proseCandidates: port }),
  });
  const app = express();
  app.use(express.json());
  app.use("/stacks", router);
  return app;
}

/** The audit app over the fixture, wired to the recording port of one candidate. */
function auditApp(fixture: KgAxisFixture, seen: ProseCandidatesRequest[]): Express {
  return appFor(fixture.db, portOf([CANDIDATE], seen));
}

/** POST once to the audit route of a Stack. */
async function postAudit(app: Express, stackId: string): Promise<request.Response> {
  return await request(app).post(`/stacks/${stackId}/contradictions/prose-audit`);
}

/** Assert the router answered 200 with exactly this summary. */
function expectSummary(response: request.Response, stackId: string, counts: Counts): void {
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ stackId, ...counts });
}

/** Register the `stack_documents` row the candidate's cited source resolves to. */
async function seedCitedSource(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction((tx) =>
    registerDocumentRow(tx, { stackId: fixture.stackId, source: SOURCE, title: "notes.md", body: "linea uno\nlinea dos" }),
  );
}

/** One stored finding row as the audit assertions read it. */
interface AuditRow {
  readonly finding_id: string;
  readonly rule: string;
  readonly runs: number;
  readonly seen_at: string;
  readonly document_id: string | null;
}

/** Every finding row of the fixture Stack, in finding-id order. */
async function auditRowsOf(fixture: KgAxisFixture): Promise<readonly AuditRow[]> {
  return await fixture.client<AuditRow[]>`
    select finding_id, rule, runs, document_id::text as document_id, first_seen_at::text as seen_at
      from kg_contradiction_findings
     where stack_id = ${fixture.stackId}
     order by finding_id`;
}

/** Count the test database's connections left idle inside an open transaction. */
async function countOpenIdleTransactions(client: KgAxisFixture["client"]): Promise<number> {
  const rows = await client<{ open: number }[]>`
    select count(*)::int as open
      from pg_stat_activity
     where datname = current_database()
       and state like 'idle in transaction%'`;
  return rows.length === 0 ? -1 : (rows[0]?.open ?? -1);
}

beforeEach(() => {
  disableEngine();
});

afterEach(() => {
  disableEngine();
  vi.unstubAllGlobals();
});

it("answers 200 with the pass summary and audits the whole Stack", async () => {
  await withKgAxisFixture("prose-audit-first", async (fixture) => {
    const documentId = await seedCitedSource(fixture);
    const urls = enableEngineTransport(() => systemOneAnswer("CONTRADICTED", 0.86));
    const seen: ProseCandidatesRequest[] = [];
    const response = await postAudit(auditApp(fixture, seen), fixture.stackId);

    expectSummary(response, fixture.stackId, {
      candidatesRead: 1,
      pairsJudged: 1,
      findingsKept: 1,
      engineOff: false,
    });
    expect(seen).toEqual([{ stackId: fixture.stackId, changeSet: { scope: "all" } }]);
    expect(urls).toHaveLength(1);
    const rows = await auditRowsOf(fixture);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rule: "prose-contradiction", document_id: documentId, runs: 1 });
  });
});

it("bills zero calls on a second identical call and writes no duplicate finding", async () => {
  await withKgAxisFixture("prose-audit-second", async (fixture) => {
    await seedCitedSource(fixture);
    const urls = enableEngineTransport(() => systemOneAnswer("CONTRADICTED", 0.86));
    const app = auditApp(fixture, []);

    await postAudit(app, fixture.stackId);
    const first = (await auditRowsOf(fixture))[0];
    const response = await postAudit(app, fixture.stackId);

    expectSummary(response, fixture.stackId, {
      candidatesRead: 1,
      pairsJudged: 0,
      findingsKept: 1,
      engineOff: false,
    });
    expect(urls).toHaveLength(1);
    const rows = await auditRowsOf(fixture);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finding_id).toBe(first?.finding_id);
    expect(rows[0]?.runs).toBe((first?.runs ?? 0) + 1);
    expect(rows[0]?.seen_at).toBe(first?.seen_at);
  });
});

it("answers a clean no-op summary when the engine is off", async () => {
  await withKgAxisFixture("prose-audit-off", async (fixture) => {
    const seen: ProseCandidatesRequest[] = [];
    const response = await postAudit(auditApp(fixture, seen), fixture.stackId);

    expectSummary(response, fixture.stackId, {
      candidatesRead: 0,
      pairsJudged: 0,
      findingsKept: 0,
      engineOff: true,
    });
    expect(seen).toHaveLength(0);
    expect(await auditRowsOf(fixture)).toHaveLength(0);
  });
});

it("defaults to the named no-op port for a KG-only deployment", async () => {
  await withKgAxisFixture("prose-audit-default-port", async (fixture) => {
    const urls = enableEngineTransport(() => systemOneAnswer("CONTRADICTED", 0.86));
    const response = await postAudit(appFor(fixture.db), fixture.stackId);

    expectSummary(response, fixture.stackId, {
      candidatesRead: 0,
      pairsJudged: 0,
      findingsKept: 0,
      engineOff: false,
    });
    expect(urls).toEqual([]);
    expect(await auditRowsOf(fixture)).toHaveLength(0);
  });
});

it("answers 404 {detail} for a Stack no row carries", async () => {
  await withKgAxisFixture("prose-audit-404", async (fixture) => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const response = await postAudit(auditApp(fixture, []), missing);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ detail: `Stack '${missing}' not found` });
  });
});

it("bills the audit route with zero idle-in-transaction connections", async () => {
  await withKgAxisFixture("prose-audit-tx", async (fixture) => {
    await seedCitedSource(fixture);
    const observed: number[] = [];
    const urls = enableEngineTransport(async () => {
      observed.push(await countOpenIdleTransactions(fixture.client));
      return await systemOneAnswer("CONTRADICTED", 0.86);
    });
    const response = await postAudit(auditApp(fixture, []), fixture.stackId);

    expect(response.status).toBe(200);
    expect(urls).toHaveLength(1);
    expect(observed).toEqual([0]);
  });
});
