/**
 * @file packages/api/src/host/api-ingest-job-member-pins.test.ts
 * @description S1 of `odd/tasks/panel-ingest-member-pins.md`: the EXACT key set of the ingest job
 * payload, level by level, as a consumer receives it over `GET /api/ingest/jobs/:jobId`.
 *
 * ## Why a pin and not a subset check
 *
 * The panel reads this payload by CAST — `(await response.json()) as IngestJob` — so a member we
 * stop sending reaches it as `undefined` with no error on either side. Only an exact sorted key
 * array per level rejects that, and the diff it demands is the whole mechanism: every additive or
 * removed member has to be acknowledged here on purpose.
 *
 * ## Why the payload comes from a real run and is read over HTTP
 *
 * A member may be lost on the way out (the viewer's `withStatusReason`, the record's own assembly in
 * `run.ts`), so pinning a builder's return value would pass while the wire lied. The job below is
 * produced by `runIngestJob` — the producer — and read back through the route the panel polls, which
 * is the only surface its cast ever sees.
 *
 * ## Where a pin fails to match the declaration, the note says which kind of difference it is
 *
 * Per key: (a) the reader always emits it, (b) it is an optional member absent from THIS payload,
 * (c) it was mistyped. Each pin carries that note, so a future diff is deliberate rather than
 * re-derived from whatever the wire happens to answer that day.
 */
import "../../../../test/fixtures/ingest-job-run.js";

import { afterEach, describe, expect, it } from "vitest";
import { lintRunOf } from "@repo/wiki/job-types";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { startHost } from "./server.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  dimensionNamed,
  fixtureFinding,
  releaseScratchRoots,
  runJob,
} from "../../../../test/fixtures/ingest-job-run.js";

/** The corpus lint row the wiki double reports, so `lint.lintRuns` has a real element. */
const CORPUS_RUN = lintRunOf(
  { dimension: "wiki", scope: "corpus", rulesRun: 2 },
  Date.now(),
  { outcome: "completed", findings: 0 },
);

/** The test database is configured for the whole suite, so every case runs under a real Stack. */
useStackEnv("job-member-pins");

afterEach(async () => {
  await releaseScratchRoots();
});

/** One settled job, its host, and the payload its own route answers. */
async function wirePayload(): Promise<Record<string, unknown>> {
  const settled = await runJob([
    dimensionNamed("wiki", {
      findings: [fixtureFinding("wiki.rule-tiered", "HIGH"), fixtureFinding("wiki.rule-untiered")],
      afterCommitLint: { dimension: "wiki", findings: [], lintRun: CORPUS_RUN },
    }),
    dimensionNamed("kg"),
  ]);
  const root = await scratchProjectRoot("job-member-pins-");
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
    ingestJobs: settled.registry,
  });
  try {
    const res = await fetch(`http://${handle.host}:${handle.port}/api/ingest/jobs/${settled.jobId}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  } finally {
    await handle.close();
  }
}

/** One nested member, or a failure naming the level instead of a `TypeError` on `undefined`. */
function member<T>(parent: Record<string, unknown>, key: string): T {
  const value = parent[key];
  if (value === undefined) {
    throw new Error(`no '${key}' in ${JSON.stringify(Object.keys(parent))}`);
  }
  return value as T;
}

/** Sorted keys of one level: the assertion, so no case can spell it a second way. */
function keysOf(level: Record<string, unknown>): readonly string[] {
  return Object.keys(level).sort();
}

/** One named entry of a map level, or a failure naming what the map actually holds. */
function entry<T>(map: Record<string, T>, key: string): T {
  const value = map[key];
  if (value === undefined) {
    throw new Error(`no '${key}' entry; got ${JSON.stringify(Object.keys(map))}`);
  }
  return value;
}

/** The first element of a list level, or a failure naming the list's length. */
function first<T>(list: readonly T[]): T {
  const value = list[0];
  if (value === undefined) throw new Error("the list carries no element to pin");
  return value;
}

/**
 * Levels 1 and 2: the job object and its lint record.
 *
 * @param payload - The job payload a consumer received.
 */
function expectTopLevels(payload: Record<string, unknown>): void {
  // Level 1, the job object. Hypothesised from `IngestJob` (types.ts:1373-1443) as all eleven
  // declared members; the wire dropped `abandonedAt`, `stalledSince` and `statusReason`, each an
  // optional member this settled run does not carry (b), so they are absent HERE by design.
  expect(keysOf(payload)).toEqual([
    "compile",
    "createdAt",
    "dimensions",
    "id",
    "ingest",
    "lint",
    "source",
    "updatedAt",
  ]);
  // Level 2, the lint record: all ten hypothesised members (the nine `JobLintState` members plus
  // the `JobLintSteps` base) are present, so nothing was corrected here.
  expect(keysOf(member<Record<string, unknown>>(payload, "lint"))).toEqual([
    "blocked",
    "byDimension",
    "findingCount",
    "findingsByDimension",
    "findingsByThreat",
    "lintRuns",
    "steps",
    "unstampedCount",
    "untieredCount",
    "verdict",
  ]);
}

/**
 * Levels 3 and 4: one `byDimension` element and one findings page.
 *
 * @param payload - The job payload a consumer received.
 */
function expectLintLevels(payload: Record<string, unknown>): void {
  const lint = member<Record<string, unknown>>(payload, "lint");
  // Level 3, one `byDimension` element: the `wiki` one, because it is the only one carrying
  // findings. Hypothesised as all seven `DimensionLintState` members; `skippedReason` and
  // `contradictions` are absent (b) — a dimension that RAN has no skip reason, and neither
  // dimension was assessed for contradictions on this run.
  expect(keysOf(entry(member<Record<string, Record<string, unknown>>>(lint, "byDimension"), "wiki")))
    .toEqual(["blocked", "findingCount", "findingsByThreat", "measurement", "untieredCount"]);
  // Level 4, the findings page: all three `DimensionFindingsPage` members, no difference.
  expect(keysOf(entry(member<Record<string, Record<string, unknown>>>(lint, "findingsByDimension"), "wiki")))
    .toEqual(["findings", "omittedCount", "truncated"]);
}

/**
 * Levels 5 and 6: one lint-run ledger row and one dimension outcome.
 *
 * @param payload - The job payload a consumer received.
 */
function expectRunLevels(payload: Record<string, unknown>): void {
  const runs = member<readonly Record<string, unknown>[]>(
    member<Record<string, unknown>>(payload, "lint"),
    "lintRuns",
  );
  // Level 5, one ledger row. Hypothesised as all nine `LintRun` members; `reason` is absent (b)
  // because a `completed` run omits it rather than writing `undefined`.
  expect(keysOf(first(runs))).toEqual([
    "dimension",
    "durationMs",
    "endedAt",
    "findings",
    "outcome",
    "rulesRun",
    "scope",
    "startedAt",
  ]);
  // Level 6, one dimension outcome. This run SUCCEEDED, so the `succeeded` arm's three members
  // are the whole set: `error` and `reason` belong to the other two arms.
  expect(keysOf(first(member<readonly Record<string, unknown>[]>(payload, "dimensions")))).toEqual([
    "name",
    "status",
    "summary",
  ]);
}

describe("the ingest job payload's member set (S1)", () => {
  it("publishes exactly these keys at every level the panel declares", async () => {
    const payload = await wirePayload();
    expectTopLevels(payload);
    expectLintLevels(payload);
    expectRunLevels(payload);
  }, 60_000);
});
