/**
 * @file test/host/ingest-job-lint-payload.test.ts
 * @description The JOB payload: an ingest runs in its own process, and the lint facts of BOTH
 * dimensions are read back off the settled record through real HTTP.
 *
 * ## Why this leg and not the MCP one
 *
 * The human's requirement, verbatim: "se está haciendo la integración por MCP, eso todavía no se
 * quiere; lo más importante es vía JOB". An MCP tool call proves a tool answers; it says nothing
 * about what a settled ingest JOB carries for the operator who later reads the record. So the
 * surface here is `POST /api/ingest?stackId=…` (`packages/api/src/host/api.ts:891-895`) and
 * `GET /api/ingest/jobs/:id` (`packages/wiki/src/viewer/api-ingest-jobs.ts:53-56`), both served by
 * a SPAWNED `dist/api.js host` (`test/fixtures/run-cli-server.ts:137-144`) — not by an in-process
 * `startHost`, and not by an MCP tool.
 *
 * ## Why a mock provider is a real provider seam and not a double
 *
 * The child is a real process and the ingest is real; only the model is scripted. `aimock`'s local
 * server is pointed at with `OPENAI_BASE_URL` + `OPENAI_API_KEY` (`test/fixtures/aimock-helper.ts`,
 * `mockOpenAIEnv`), which is exactly how a deployment names a provider, so the run needs no
 * credential of its own and can never call a real one. `stubCannedCompile` supplies the two model
 * answers a compile makes.
 *
 * ## Which arm the absences pin
 *
 * A clean source with a canned compile PASSES, so this file pins the PASS arm: `verdict` is
 * `proceed`, every dimension's step is `complete`, and the two members that exist only for a run
 * that never executed — `JobLintStep.reason` (`types.ts:826-831`) and `DimensionLintState.
 * skippedReason` — must be ABSENT. An empty-payload assertion would pass on nothing; these cannot.
 */

import { describe, expect, it } from "vitest";

import { mockOpenAIEnv, stubCannedCompile, useAimockLifecycle } from "../fixtures/aimock-helper.js";
import type { MockClaudeHandle } from "../fixtures/aimock-helper.js";
import { startViewerCLI } from "../fixtures/run-cli-server.js";
import { useStackEnv } from "../fixtures/stack-env.js";

/** The file's cases all need a Stack: the job record is mirrored against one. */
useStackEnv("job-lint-payload");

/** A mock provider and a scratch project with a source, torn down after each case. */
const aimock = useAimockLifecycle("job-lint-payload");

/** The ingest pays a real compile; the default 5 s is nowhere near enough. */
const TEST_TIMEOUT_MS = 180_000;

/** How long a job may stay unsettled before the poll gives up. */
const SETTLE_TIMEOUT_MS = 120_000;

/** How often the job record is re-read while it runs. */
const POLL_MS = 250;

/** The statuses that mean the job will not change again, as the record carries them. */
const SETTLED = new Set(["succeeded", "failed"]);

/**
 * The dimensions this run must enable, named rather than inherited.
 *
 * Unset, the switch enables `wiki` alone and the compile answers `kg: disabled by
 * LLMWIKI_DIMENSIONS` — which is how a record can name a dimension and still never have run it. A
 * job payload test that inherited that would assert the absence of the very member it exists for.
 */
const DIMENSIONS = "wiki,kg";

/** The KG extraction tool: the open candidate contract (`core/candidates/contract.ts:52`). */
const CANDIDATES_TOOL = "KGSchema";

/** The rule the deterministic arm reports for an entity no relation names. */
const ORPHAN_RULE = "kg.orphan-entity";

/**
 * Script the KG extraction: three entities and one relation, so `Beacon` is a measured orphan.
 *
 * This is the DETERMINISTIC arm, and the reason this file needs no engine: the orphan rule reads
 * the stored rows (`core/lint/orphan-entity.ts`, `engine: "deterministic"`), so the graph half of
 * the assertion is decided by these three rows and by nothing a model could say differently
 * tomorrow.
 *
 * @param mock - The running aimock handle to program.
 */
function stubCandidateExtraction(mock: MockClaudeHandle): void {
  mock.mock.onToolCall(CANDIDATES_TOOL, {
    toolCalls: [
      {
        name: CANDIDATES_TOOL,
        arguments: {
          // `Beacon` is the point: a listed entity that appears in NO triplet, so the stored graph
          // has exactly one row no accepted relationship names.
          entities: [{ type: "System", name: "Beacon" }],
          triplets: [
            {
              subject: { type: "System", name: "Gateway" },
              relation: { type: "requires" },
              object: { type: "Process", name: "Ledger" },
            },
          ],
        },
      },
    ],
  });
}

/** One job record, narrowed to the members this file reads. */
interface JobRecord {
  readonly ingest?: { readonly status: string; readonly message?: string };
  readonly compile?: { readonly status: string };
  readonly lint?: {
    readonly verdict?: string;
    readonly blocked?: boolean;
    readonly steps?: Record<string, { status: string; reason?: string }>;
    readonly byDimension?: Record<string, { findingCount?: number; skippedReason?: string }>;
    readonly findingsByDimension?: Record<
      string,
      { findingCount?: number; findings?: ReadonlyArray<{ rule?: string; file?: string }> }
    >;
  };
  readonly dimensions?: Record<string, { status: string }>;
}

/** Sleep without a dependency: the poll interval is the whole of what is needed. */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read one job until it settles, or fail naming the last record it saw.
 *
 * @param url - The single-job URL, Stack already named.
 * @returns The settled record.
 */
async function settledJob(url: string): Promise<JobRecord> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let last: JobRecord | undefined;
  while (Date.now() < deadline) {
    const response = await fetch(url);
    if (response.status !== 200) throw new Error(`GET ${url} answered ${String(response.status)}`);
    last = (await response.json()) as JobRecord;
    if (SETTLED.has(last.ingest?.status ?? "")) return last;
    await pause(POLL_MS);
  }
  throw new Error(`the ingest job never settled within ${String(SETTLE_TIMEOUT_MS)} ms: ${JSON.stringify(last)}`);
}

/**
 * The record's lint state, insisted on, so a case reads it without a chain of `?.`.
 *
 * @param job - The settled record.
 * @returns Its lint state.
 */
function lintOfRecord(job: JobRecord): NonNullable<JobRecord["lint"]> {
  const lint = job.lint;
  expect(lint, JSON.stringify(job)).toBeDefined();
  return lint as NonNullable<JobRecord["lint"]>;
}

/**
 * The PASS arm and the per-dimension steps and counts, asserted as present.
 *
 * @param job - The settled record.
 */
function expectSettledLint(job: JobRecord): void {
  const lint = lintOfRecord(job);
  const steps = lint.steps ?? {};
  const byDimension = lint.byDimension ?? {};
  expect(lint.verdict).toBe("proceed");
  expect(lint.blocked).toBe(false);
  // BOTH dimensions are named, and NEITHER is one that never ran: its step is `complete` and carries
  // no `reason` (the member a `no-ejecutado` step has instead).
  expect(Object.keys(steps).sort()).toEqual(["kg", "wiki"]);
  expect(steps["kg"]?.status).toBe("complete");
  expect(steps["wiki"]?.status).toBe("complete");
  expect("reason" in (steps["kg"] ?? {})).toBe(false);
  expect(byDimension["kg"]?.findingCount).toBe(1);
  expect("skippedReason" in (byDimension["kg"] ?? {})).toBe(false);
  expect(byDimension["wiki"]?.findingCount).toBeDefined();
}

/**
 * BOTH SIDES of the deterministic rule, and the semantic arm pinned as ABSENCE.
 *
 * @param job - The settled record.
 */
function expectKgArm(job: JobRecord): void {
  const lint = lintOfRecord(job);
  const pages = lint.findingsByDimension ?? {};
  const kgFindings = pages["kg"]?.findings ?? [];
  const orphans = kgFindings.filter((finding) => finding.rule === ORPHAN_RULE);
  // The entity no relation names is reported; every entity an ACCEPTED relation names is not. Without
  // the second half, a report flagging the whole graph would pass.
  expect(orphans.map((finding) => finding.file), JSON.stringify(kgFindings)).toEqual(["entity:Beacon"]);
  expect(kgFindings.filter((finding) => /Gateway|Ledger/.test(finding.file ?? ""))).toEqual([]);
  // THE SEMANTIC ARM, pinned as ABSENCE and never as a zero: no contradiction engine is configured
  // here, so no assessment ran and the record says UNKNOWN by leaving the member out
  // (`services/ingest/jobs/types.ts:533-541`, the durability arm). A present `contradictions` with
  // empty lists would claim "evaluated and clean" — an assertion nobody made.
  expect("contradictions" in ((lint.byDimension ?? {})["kg"] ?? {})).toBe(false);
  expect(pages["wiki"]).toBeDefined();
}

describe("the settled ingest job carries both dimensions' lint", () => {
  it("records kg and wiki lint facts on the job payload read over HTTP", async (ctx) => {
    const stackId = process.env["AKS_STACK_ID"];
    if (stackId === undefined || stackId === "") {
      ctx.skip("no Stack installed for this case");
      return;
    }
    const mock = await aimock.start();
    // ORDER IS THE MATCHING RULE: fixtures are tried in registration order, and
    // `stubCannedCompile` ends with an `onMessage(/.*/)` that answers everything. Registering the
    // graph extraction first is what makes the tool call reach the graph dimension at all.
    stubCandidateExtraction(mock);
    stubCannedCompile(mock, "Job Payload Probe");
    const root = await aimock.makeWorkspace("# Job payload probe\n\nThe Gateway requires the Ledger.\n");
    const viewer = await startViewerCLI(
      ["--port", "0"],
      root,
      undefined,
      { ...mockOpenAIEnv(mock), LLMWIKI_DIMENSIONS: DIMENSIONS },
    );
    try {
      const base = `http://${viewer.host}:${String(viewer.port)}`;
      const accepted = await fetch(`${base}/api/ingest?stackId=${stackId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: "sources/intro.md", async: true }),
      });
      expect(accepted.status, await accepted.clone().text()).toBe(202);
      const { jobId } = (await accepted.json()) as { jobId: string };
      const job = await settledJob(`${base}/api/ingest/jobs/${jobId}?stackId=${stackId}`);
      expect(job.ingest?.status, JSON.stringify(job)).toBe("succeeded");
      expectSettledLint(job);
      expectKgArm(job);
    } finally {
      await viewer.kill();
    }
  }, TEST_TIMEOUT_MS);
});
