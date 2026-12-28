/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/prose-pass.test.ts
 * @description T5 (S2, S3, S5): the DB-aware prose pass — change-set gating bills only the touched
 * page's pair, a pair whose derived finding id is already stored costs 0 vendor calls and still
 * refreshes the row (bump `runs`, keep `first_seen_at`, never reset a non-`reported` status), the
 * engine off or a blank key is a clean no-op, a pair that produced NO finding leaves no row and is
 * re-judged on a later run, and the compile hook feeds the pass the compiled page as its change
 * set.
 *
 * No vendor is called here: every runtime is injected and every client is `ScriptedJevClient`.
 */
import { expect, it } from "vitest";
import { sql } from "drizzle-orm";

import type {
  ProseCandidate,
  ProseCandidatesChangeSet,
  ProseCandidatesPort,
  ProseCandidatesRequest,
} from "@repo/foundation/prose-candidates-port";
import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";

import type { JevEnv } from "../jev/config.js";
import { registerDocumentRow } from "../document-consolidation.js";
import { ScriptedJevClient, choiceAnswer, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionClient, JevDecisionResponse } from "../jev/types.js";
import type { CommittedAssessmentAfterCommit } from "../lint/committed-graph-assessment.js";
import type { ContradictionRuntime } from "../lint/contradiction-runtime.js";
import { PROSE_JUDGEMENT_QUESTION_ID } from "../semantic/prose-assess.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { createTransactionRunner } from "../../db.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runProseContradictionPass, withProsePass } from "./prose-pass.js";
import type { ProsePassSummary } from "./prose-pass.js";

/** The cited source identity the wiki reader reports for the default candidate. */
const SOURCE = "prose-pass/notes.md";

/** The default candidate: one cited paragraph on the `policy` page. */
const BASE: ProseCandidate = {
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

/** A second candidate on another page, so gating has something to exclude. */
const OTHER: ProseCandidate = {
  ...BASE,
  pageSlug: "other",
  pageLine: 3,
  claimText: "Otra regla.",
  claimHash: proseCandidateClaimHash("Otra regla.", "gamma\ndelta"),
  citedFile: "other.md",
  citation: "other.md:1-2",
  lineStart: 1,
  lineEnd: 2,
  spanText: "gamma\ndelta",
  citedSourceIdentity: "prose-pass/other.md",
};

/** One candidate with its fields changed; a changed claim re-hashes the pair. */
function candidate(overrides: Partial<ProseCandidate> = {}): ProseCandidate {
  const claimText = overrides.claimText ?? BASE.claimText;
  const spanText = overrides.spanText ?? BASE.spanText;
  return { ...BASE, claimText, spanText, claimHash: proseCandidateClaimHash(claimText, spanText), ...overrides };
}

/** One scripted vendor response for the prose choice question. */
function answer(label: string, confidence: number): JevDecisionResponse {
  const probabilities = { [label]: confidence };
  return vendorResponse({ [PROSE_JUDGEMENT_QUESTION_ID]: choiceAnswer(label, probabilities, confidence) });
}

/** The engine runtime over a scripted client, so the call count is observable. */
function runtimeFor(client: ScriptedJevClient): ContradictionRuntime {
  const config = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
  return { client, model: "jev-test", config };
}

/** A port over `candidates` that honors the change-set gate and records every request. */
function gatedPort(
  candidates: readonly ProseCandidate[],
  seen: ProseCandidatesRequest[] = [],
): ProseCandidatesPort {
  return {
    read: (request) => {
      seen.push(request);
      if (request.changeSet.scope === "all") return Promise.resolve(candidates);
      const allowed = new Set(request.changeSet.pageSlugs);
      return Promise.resolve(candidates.filter((entry) => allowed.has(entry.pageSlug)));
    },
  };
}

/** Run one pass on the fixture's database through its transaction runner. */
function runPass(
  fixture: KgAxisFixture,
  runtime: ContradictionRuntime,
  port: ProseCandidatesPort,
  changeSet: ProseCandidatesChangeSet,
): ReturnType<typeof runProseContradictionPass> {
  const run = createTransactionRunner(fixture.db);
  return runProseContradictionPass(run, fixture.stackId, port, changeSet, { runtime });
}

/** Register the `stack_documents` row the default candidate's cited source resolves to. */
async function seedDocument(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction((handle) =>
    registerDocumentRow(handle, { stackId: fixture.stackId, source: SOURCE, body: "linea uno\nlinea dos", title: "notes.md" }),
  );
}

/** The summary a pass answers with zero candidates read. */
function noOpSummaryOf(stackId: string, engineOff: boolean): ProsePassSummary {
  return { stackId, candidatesRead: 0, pairsJudged: 0, findingsKept: 0, engineOff };
}

/** One stored finding row as the assertions read it. */
interface StoredRow {
  readonly finding_id: string;
  readonly rule: string;
  readonly runs: number;
  readonly status: string;
  readonly first_seen_at: string;
  readonly resolved_at: string | null;
  readonly document_id: string | null;
}

/** Every finding row of the fixture Stack, in finding-id order. */
async function findingsOf(fixture: KgAxisFixture): Promise<readonly StoredRow[]> {
  return await fixture.client<StoredRow[]>`
    select finding_id, rule, runs, status, first_seen_at::text as first_seen_at,
           resolved_at::text as resolved_at, document_id::text as document_id
      from kg_contradiction_findings
     where stack_id = ${fixture.stackId}
     order by finding_id`;
}

/** The `policy`-only change set every compile-shaped case uses. */
const POLICY_ONLY: ProseCandidatesChangeSet = { scope: "changed", pageSlugs: ["policy"] };

/** Count this database's connections left idle inside an open transaction. */
async function idleInTransactionCount(fixture: KgAxisFixture): Promise<number> {
  const rows = await fixture.client<{ count: number }[]>`
    select count(*)::int as count
      from pg_stat_activity
     where datname = current_database()
       and state like 'idle in transaction%'`;
  return rows[0]?.count ?? -1;
}

  it("bills only the touched page's pair and resolves documentId from stack_documents", async () => {
    await withKgAxisFixture("prose-pass-gate", async (fixture) => {
      const documentId = await seedDocument(fixture);
      const seen: ProseCandidatesRequest[] = [];
      const client = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);

      const summary = await runPass(fixture, runtimeFor(client), gatedPort([candidate(), OTHER], seen), POLICY_ONLY);

      expect(seen).toEqual([{ stackId: fixture.stackId, changeSet: POLICY_ONLY }]);
      expect(client.requests).toHaveLength(1);
      const state = JSON.parse(client.requests[0]?.state ?? "{}") as { claim: { page: string } };
      expect(state.claim.page).toBe("policy");
      expect(summary).toEqual({
        stackId: fixture.stackId,
        candidatesRead: 1,
        pairsJudged: 1,
        findingsKept: 1,
        engineOff: false,
      });
      const rows = await findingsOf(fixture);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ rule: "prose-contradiction", document_id: documentId });
    });
  });

  it("costs zero calls and bumps runs when the pair's finding id is already stored", async () => {
    await withKgAxisFixture("prose-pass-rebill", async (fixture) => {
      await seedDocument(fixture);
      const first = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);
      await runPass(fixture, runtimeFor(first), gatedPort([candidate()]), POLICY_ONLY);
      const before = (await findingsOf(fixture))[0];

      const second = new ScriptedJevClient([]);
      const summary = await runPass(fixture, runtimeFor(second), gatedPort([candidate()]), POLICY_ONLY);
      const rows = await findingsOf(fixture);

      expect(second.requests).toHaveLength(0);
      expect(summary).toEqual({
        stackId: fixture.stackId,
        candidatesRead: 1,
        pairsJudged: 0,
        findingsKept: 1,
        engineOff: false,
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.finding_id).toBe(before?.finding_id);
      expect(rows[0]?.runs).toBe((before?.runs ?? 0) + 1);
      expect(rows[0]?.first_seen_at).toBe(before?.first_seen_at);
    });
  });

  it("never resets a non-reported status on a re-run", async () => {
    await withKgAxisFixture("prose-pass-status", async (fixture) => {
      await seedDocument(fixture);
      const first = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);
      await runPass(fixture, runtimeFor(first), gatedPort([candidate()]), POLICY_ONLY);
      await fixture.client`
        update kg_contradiction_findings
           set status = 'refuted', resolved_at = now()
         where stack_id = ${fixture.stackId}`;

      await runPass(fixture, runtimeFor(new ScriptedJevClient([])), gatedPort([candidate()]), POLICY_ONLY);
      const row = (await findingsOf(fixture))[0];

      expect(row?.status).toBe("refuted");
      expect(row?.resolved_at).not.toBeNull();
      expect(row?.runs).toBe(2);
    });
  });

  it("re-judges a pair that produced no finding on a later run", async () => {
    await withKgAxisFixture("prose-pass-rejudge", async (fixture) => {
      await seedDocument(fixture);
      const changeSet: ProseCandidatesChangeSet = { scope: "all" };
      const supported = new ScriptedJevClient([answer("SUPPORTED", 0.99)]);
      const first = await runPass(fixture, runtimeFor(supported), gatedPort([candidate()]), changeSet);
      expect(first).toMatchObject({ pairsJudged: 1, findingsKept: 0 });
      expect(await findingsOf(fixture)).toEqual([]);

      const contradicted = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);
      const second = await runPass(fixture, runtimeFor(contradicted), gatedPort([candidate()]), changeSet);
      expect(contradicted.requests).toHaveLength(1);
      expect(second).toMatchObject({ pairsJudged: 1, findingsKept: 1 });
      expect(await findingsOf(fixture)).toHaveLength(1);
    });
  });

  it("is a clean no-op when the switch is off or the key is blank", async () => {
    const envs: readonly JevEnv[] = [
      {},
      { LLMWIKI_CONTRADICTION_ENGINE: "1", TYPESAFE_API_KEY: "   " },
    ];
    for (const [index, env] of envs.entries()) {
      await withKgAxisFixture(`prose-pass-off-${String(index)}`, async (fixture) => {
        const seen: ProseCandidatesRequest[] = [];
        const run = createTransactionRunner(fixture.db);
        const summary = await runProseContradictionPass(
          run,
          fixture.stackId,
          gatedPort([candidate()], seen),
          { scope: "all" },
          { env },
        );
        expect(summary).toEqual(noOpSummaryOf(fixture.stackId, true));
        expect(seen).toHaveLength(0);
        expect(await findingsOf(fixture)).toHaveLength(0);
      });
    }
  });

  it("feeds the compiled page as the changed gate and returns the assessment report", async () => {
    await withKgAxisFixture("prose-pass-compile", async (fixture) => {
      await seedDocument(fixture);
      const report: Awaited<ReturnType<CommittedAssessmentAfterCommit>> = {
        contradictions: { dimension: "kg", status: "evaluated", findings: [], openBlocks: [] },
      };
      const seen: ProseCandidatesRequest[] = [];
      const client = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);
      const step = withProsePass(async () => report, {
        stackId: fixture.stackId,
        databaseUrl: freshDatabaseUrl(),
        pageSlug: "policy",
        port: gatedPort([candidate(), OTHER], seen),
        runtime: runtimeFor(client),
      });

      const returned = await step();

      expect(returned).toEqual(report);
      expect(seen).toEqual([{ stackId: fixture.stackId, changeSet: POLICY_ONLY }]);
      expect(client.requests).toHaveLength(1);
      expect(await findingsOf(fixture)).toHaveLength(1);
    });
  });

  it("skips the port entirely when the engine is off", async () => {
    await withKgAxisFixture("prose-pass-compile-off", async (fixture) => {
      const report: Awaited<ReturnType<CommittedAssessmentAfterCommit>> = {
        contradictions: { dimension: "kg", status: "evaluated", findings: [], openBlocks: [] },
      };
      const seen: ProseCandidatesRequest[] = [];
      const step = withProsePass(async () => report, {
        stackId: fixture.stackId,
        databaseUrl: freshDatabaseUrl(),
        pageSlug: "policy",
        port: gatedPort([candidate()], seen),
        env: {},
      });

      expect(await step()).toEqual(report);
      expect(seen).toEqual([]);
    });
  });

  it("stores the live document id when a superseded row shares the path", async () => {
    await withKgAxisFixture("prose-pass-live-doc", async (fixture) => {
      const liveId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
      await fixture.db.execute(sql`
        insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash, superseded_at)
        values
          ('00000000-0000-4000-8000-000000000001', ${fixture.stackId}, 'notes.md', ${SOURCE}, 16, 'old-hash', now()),
          (${liveId}::uuid, ${fixture.stackId}, 'notes.md', ${SOURCE}, 16, 'live-hash', null)
      `);
      const client = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);

      await runPass(fixture, runtimeFor(client), gatedPort([candidate()]), POLICY_ONLY);

      const rows = await findingsOf(fixture);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.document_id).toBe(liveId);
    });
  });

  it("bills the compile hook with zero idle-in-transaction connections", async () => {
    await withKgAxisFixture("prose-pass-compile-tx", async (fixture) => {
      await seedDocument(fixture);
      const report: Awaited<ReturnType<CommittedAssessmentAfterCommit>> = {
        contradictions: { dimension: "kg", status: "evaluated", findings: [], openBlocks: [] },
      };
      const scripted = new ScriptedJevClient([answer("CONTRADICTED", 0.86)]);
      const observed: number[] = [];
      const client: JevDecisionClient = {
        decide: async (request) => {
          observed.push(await idleInTransactionCount(fixture));
          return await scripted.decide(request);
        },
      };
      const step = withProsePass(async () => report, {
        stackId: fixture.stackId,
        databaseUrl: freshDatabaseUrl(),
        pageSlug: "policy",
        port: gatedPort([candidate()]),
        runtime: { ...runtimeFor(scripted), client },
      });

      await step();

      expect(observed).toEqual([0]);
      expect(scripted.requests).toHaveLength(1);
      expect(await findingsOf(fixture)).toHaveLength(1);
    });
  });

  it("hands the coordinator's scope to the wrapped assessment", async () => {
    await withKgAxisFixture("prose-pass-scope", async (fixture) => {
      const report: Awaited<ReturnType<CommittedAssessmentAfterCommit>> = {
        contradictions: { dimension: "kg", status: "evaluated", findings: [], openBlocks: [] },
      };
      const seen: unknown[] = [];
      const step = withProsePass(async (scope) => {
        seen.push(scope);
        return report;
      }, {
        stackId: fixture.stackId,
        databaseUrl: freshDatabaseUrl(),
        pageSlug: "policy",
        port: gatedPort([candidate()]),
        env: {},
      });
      const scope = { tx: undefined };

      expect(await step(scope)).toEqual(report);
      expect(seen).toEqual([scope]);
    });
  });
