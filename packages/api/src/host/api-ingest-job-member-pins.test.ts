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
import {
  PANEL_INGEST_MEMBERS,
  PANEL_INGEST_MEMBERS_PROVENANCE,
} from "../../../../test/fixtures/panel-ingest-members.js";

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

/** One plain object, as a container a path can descend INTO. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The entries a `[]` segment stands for: every element of an array, or every entry of a KEYED
 * object — the panel reads `byDimension[d]` off a map, so the fixture's `[]` means "each entry",
 * never "this must be an array". `undefined` when the value is neither, or when it holds nothing.
 *
 * @param value - The member a `[]` segment was applied to.
 * @returns The entries the next segment must resolve on.
 */
function collectionOf(value: unknown): readonly unknown[] | undefined {
  const entries = Array.isArray(value)
    ? (value as readonly unknown[])
    : isRecord(value)
      ? Object.values(value)
      : undefined;
  return entries === undefined || entries.length === 0 ? undefined : entries;
}

/**
 * Descend one declared path, recording it once per container that does not carry it.
 *
 * `[]` marks "every entry of this collection", so a leaf is required on EACH of them: presence on one
 * of two dimensions is not the contract the cast relies on. Presence is `Object.hasOwn`, never
 * truthiness — `false`, `0` and `""` are values a consumer reads.
 *
 * @param container - The node the remaining segments are read from.
 * @param parts - The remaining segments of the path.
 * @param declared - The path as the fixture spells it, for the failure message.
 * @param missing - Collector the caller asserts on.
 */
function descend(
  container: unknown,
  parts: readonly string[],
  declared: string,
  missing: string[],
): void {
  const head = parts[0];
  if (head === undefined) return;
  const everyElement = head.endsWith("[]");
  const key = everyElement ? head.slice(0, -2) : head;
  if (!isRecord(container) || !Object.hasOwn(container, key)) {
    missing.push(declared);
    return;
  }
  const value = container[key];
  const rest = parts.slice(1);
  if (everyElement) {
    const entries = collectionOf(value);
    if (entries === undefined) {
      missing.push(`${declared} (no entry to resolve it on)`);
      return;
    }
    if (rest.length === 0) return;
    for (const element of entries) descend(element, rest, declared, missing);
    return;
  }
  descend(value, rest, declared, missing);
}

describe("every member the panel declares exists on the wire (S3)", () => {
  it("states where the transcript came from, then resolves every path nested", async () => {
    const provenance = PANEL_INGEST_MEMBERS_PROVENANCE;
    // Provenance FIRST: a walk over a transcript nobody can source is a claim about nothing. Every
    // field is REQUIRED, and the two that can lie are asserted by content — `transcription` has one
    // honest value and `panelRevision` must read as second-hand.
    expect(provenance.transcription).toBe("second-hand");
    expect(provenance.panelRevision.startsWith("second-hand via ")).toBe(true);
    // The exact key set, BIDIRECTIONAL: a missing field is named here as a key-set diff instead of
    // crashing the loop below on `undefined.trim()`, and a stray extra key fails it too — a
    // `toContain` or a subset check would let both ride along unnoticed.
    expect(Object.keys(PANEL_INGEST_MEMBERS_PROVENANCE).sort()).toEqual([
      "panelRevision",
      "provenanceScope",
      "sourcePath",
      "transcription",
    ]);
    for (const field of ["sourcePath", "provenanceScope", "panelRevision", "transcription"] as const) {
      expect(provenance[field].trim().length, `empty provenance field: ${field}`).toBeGreaterThan(0);
    }
    const payload = await wirePayload();
    const missing: string[] = [];
    for (const declared of PANEL_INGEST_MEMBERS) {
      descend(payload, declared.path.split("."), declared.path, missing);
    }
    expect(missing).toEqual([]);
  }, 60_000);
});
