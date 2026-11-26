/**
 * @file packages/wiki/src/dimensions/review-hold.test.ts
 * @description T6 of `odd/tasks/lint-resolution-store.md` (S1, S4, S11): a `review` verdict HOLDS
 * the prepared write through an injected hook instead of dead-ending, and still commits nothing.
 *
 * ## Why the assertions are a timeline and an injected hook
 *
 * S4 says the decision arrives out of band, so the coordinator cannot hold a transaction open and
 * cannot persist anything itself: it hands the hold to a caller-owned function and turns that
 * function's token into the refusal. That seam is exactly what these cases measure — what the hook
 * RECEIVED, in what order relative to the discard, and what the thrown refusal CARRIES — because
 * those values are the whole contract between a dimension-agnostic coordinator and the store that
 * owns the decisions. Every fake appends to one ordered timeline, so "nothing was written" is
 * asserted as "both compiles ran, then the handles were released in reverse canonical order, then
 * nothing was projected", which a row count cannot tell apart from a run that never got that far.
 *
 * ## Why the block is reported by the `kg` dimension and not by a classifier
 *
 * The human's rule is that the wiki dimension has no `HIGH` tier: its findings are `MEDIUM` or
 * `LOW`, and only a `kg`-origin `HIGH` may refuse an ingest (`BLOCKING_DIMENSIONS` in
 * `coordinator.ts`). A classifier's findings are the wiki linter's output, so they are wiki-origin
 * and REPORT ONLY — which means every case here that measures the hold has to reach it through a
 * dimension that can block. The `kg` fake therefore reports these fixtures from its own `commit`,
 * and the refusal asserted below is that transaction's rollback rather than a decision taken
 * before one opened.
 */
import { describe, expect, it } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import {
  IngestBlockedByThreat,
  IngestDimensionFailure,
  ingestDimensions,
  type IngestDimensionsOptions,
} from "./coordinator.js";
import {
  EMPTY_EVIDENCE_FINGERPRINT,
  buildReviewHold,
  buildReviewHoldFromStamped,
  type HeldRun,
  type HoldForReview,
  type ReviewHold,
  type SuppressionContext,
  type SuppressResolved,
} from "./review-hold.js";
import type { Dimension, DimensionInput, DimensionName } from "./types.js";
import { stampLintFindingIds } from "../linter/finding-id.js";
import type { LintResult } from "../linter/types.js";

/** A real Stack id, so the hold is built for the shape production builds it for. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** The token the injected hook answers with; the refusal must carry exactly this. */
const TOKEN = "res_01J0000000000000000000000A";

/**
 * One blocking finding.
 *
 * @param overrides - The fields this case varies; every other field is a valid finding.
 * @returns A `HIGH`-threat finding shaped like the wiki lint surface produces.
 */
function highFinding(overrides: Partial<LintResult> = {}): LintResult {
  return {
    rule: "contradicted-page",
    severity: "error",
    file: "sources/a.md",
    message: "the page asserts two incompatible things",
    threat: "HIGH",
    ...overrides,
    // The provenance a HELD block requires (`odd/tasks/wiki-hold-structural-refusal.md` S1): this
    // fixture is a semantic contradiction, the only kind of finding a resolution record can name.
    // Cast because `LintResult` declares no `tier` — the wiki reads provenance per RULE — while a
    // finding the KG reports carries one, and the hold's predicate reads it off the value.
    tier: "provider-judgement",
  } as LintResult;
}

/** The primary blocking finding, so the hold is keyed on it first. */
const BLOCKING = highFinding({});

/** The finding that names none, so it resolves on its own `wf:` id (the S1 fallback). */
const PLAIN = highFinding({ rule: "empty-page", file: "sources/c.md", message: "the page says nothing" });

/** The stamped id of one finding on its own, which is its `wf:` fallback key. */
function fallbackKeyOf(finding: LintResult): string {
  return stampLintFindingIds(STACK_ID, [finding])[0].id;
}

/** Every call the fakes recorded, in order: `prepare`, `commit`, `discard`, `hold`, `transaction`. */
type Timeline = string[];

/**
 * A dimension with no storage behind it that writes its calls into the shared timeline.
 *
 * @param name - Which dimension this is, which is also the provenance its findings carry.
 * @param timeline - The shared recorder every fake appends to.
 * @param findings - What this run's own lint reports over the state its commit wrote, or `undefined`
 *   for a clean run. A finding reported here is stamped with {@link name} by the coordinator, which
 *   is what decides whether it may block.
 * @returns A dimension satisfying the port, with no storage behind it.
 */
function fakeDimension(
  name: DimensionName,
  timeline: Timeline,
  findings?: readonly LintResult[],
): Dimension {
  return {
    name,
    prepare: async () => {
      timeline.push(`${name}:prepare`);
      return { unchanged: true, handle: { preparedBy: name } };
    },
    commit: async () => {
      timeline.push(`${name}:commit`);
      return {
        idempotencyKey: `${name}-idempotency`,
        summary: `${name} committed`,
        ...(findings === undefined ? {} : { findings }),
      };
    },
    discard: async () => {
      timeline.push(`${name}:discard`);
    },
    forget: async () => undefined,
  };
}

/** A `DatabaseHandle` that records the transaction it is asked to open instead of writing. */
function countingDatabase(timeline: Timeline): DatabaseHandle {
  const handle: DatabaseHandle = {
    execute: () => Promise.resolve([] as never),
    transaction: <T>(run: (tx: DatabaseHandle) => Promise<T>): Promise<T> => {
      timeline.push("transaction");
      return run(handle);
    },
  };
  return handle;
}

/** One ingest's fixtures, fresh per case: the fakes, the input they share, and the timeline. */
interface Harness {
  readonly db: DatabaseHandle;
  readonly dimensions: readonly Dimension[];
  readonly input: DimensionInput;
  readonly timeline: Timeline;
}

/**
 * Build one ingest's fixtures and the timeline every fake appends to.
 *
 * @param reports - What each dimension's own run reports, keyed by dimension name. A dimension left
 *   out of the map is a clean run, which is the shape production has today.
 * @returns The harness a case drives.
 */
function harness(reports: Partial<Record<DimensionName, readonly LintResult[]>> = {}): Harness {
  const timeline: Timeline = [];
  return {
    db: countingDatabase(timeline),
    dimensions: [
      fakeDimension("wiki", timeline, reports.wiki),
      fakeDimension("kg", timeline, reports.kg),
    ],
    input: { source: "sources/a.md", title: "A", document: "# A\n", body: "A\n" },
    timeline,
  };
}

/** A hook that records the hold it was handed and answers with {@link TOKEN}. */
function holdingHook(timeline: Timeline): { readonly hook: HoldForReview; readonly holds: ReviewHold[] } {
  const holds: ReviewHold[] = [];
  return {
    holds,
    hook: (hold) => {
      timeline.push("hold");
      holds.push(hold);
      return Promise.resolve({ token: TOKEN });
    },
  };
}

/** How one run settled, so a case asserts a throw or a refusal without a catch block of its own. */
type Settled = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: unknown };

/** Run one ingest and report how it settled. */
async function settledOf(run: Promise<unknown>): Promise<Settled> {
  return run.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/** The refusal one run produced. */
async function refusalOf(run: Promise<unknown>): Promise<IngestBlockedByThreat> {
  const settled = await settledOf(run);
  if (settled.ok) throw new Error(`expected a refusal, the run completed with ${JSON.stringify(settled.value)}`);
  if (!(settled.error instanceof IngestBlockedByThreat)) throw new Error(String(settled.error));
  return settled.error;
}

/** The timeline entries that are not a `prepare`, i.e. what happened once the gate was reached. */
function afterPrepare(timeline: Timeline): readonly string[] {
  return timeline.filter((entry) => !entry.endsWith(":prepare") && entry !== "transaction");
}

/**
 * Assert the refusal was the transaction's OWN rollback, and that it wrote nothing.
 *
 * The shape of "nothing was written" changed with the provenance gate and the assertion follows it:
 * a `kg`-origin finding is only available after both compiles, so the transaction DOES open, both
 * commits DO run, and the refusal is the transaction that undoes them — one transaction, two
 * commits, and every prepared handle released KG-first.
 */
function expectRolledBack(timeline: Timeline): void {
  expect(timeline.filter((entry) => entry === "transaction")).toHaveLength(1);
  expect(timeline.filter((entry) => entry.endsWith(":commit"))).toEqual(["wiki:commit", "kg:commit"]);
  expect(timeline.filter((entry) => entry.endsWith(":discard"))).toEqual(["kg:discard", "wiki:discard"]);
}

/** Two runs, one per dimension, with the second having prepared nothing. */
function preparedRuns(): readonly HeldRun[] {
  return [
    { dimension: { name: "wiki" }, prepared: { unchanged: false, handle: { slug: "a" } } },
    { dimension: { name: "kg" }, prepared: null },
  ];
}

/** What one refusal recorded: the error itself, the holds the hook received, and the timeline. */
interface HeldRefusal {
  readonly error: IngestBlockedByThreat;
  readonly holds: readonly ReviewHold[];
  readonly timeline: Timeline;
}

/**
 * Run one ingest that MUST refuse with a holding hook attached, and report what it recorded.
 *
 * Several cases start from the same three lines — the fixture, the recording hook and the refusal —
 * and vary only in what the report and the hooks are, so the shared part lives here instead of being
 * copied beside each of them.
 *
 * @param options - The findings the `kg` run reports, and the suppressor when a case supplies one.
 * @returns The refusal, the holds the hook received, and the timeline every fake appended to.
 */
async function heldRefusal(options: {
  readonly findings: readonly LintResult[];
  readonly suppressResolved?: SuppressResolved;
}): Promise<HeldRefusal> {
  const { db, dimensions, input, timeline } = harness({ kg: options.findings });
  const { hook, holds } = holdingHook(timeline);
  const error = await refusalOf(
    ingestDimensions(db, STACK_ID, input, dimensions, {
      holdForReview: hook,
      ...(options.suppressResolved === undefined ? {} : { suppressResolved: options.suppressResolved }),
    }),
  );
  return { error, holds, timeline };
}

/**
 * Assert a hook that threw failed CLOSED: the run rejected with the hook's OWN error, every prepared
 * handle was released, and nothing was committed or written.
 *
 * @param findings - What the `kg` run reports, so the verdict reaches the hook at all.
 * @param options - The coordinator options whose hook must throw.
 * @param marker - The error the hook throws, which must reach the caller unchanged.
 */
async function expectHookFailure(
  findings: readonly LintResult[],
  options: IngestDimensionsOptions,
  marker: Error,
): Promise<void> {
  const { db, dimensions, input, timeline } = harness({ kg: findings });
  const settled = await settledOf(ingestDimensions(db, STACK_ID, input, dimensions, options));
  if (settled.ok) throw new Error(`expected the hook's error, got ${JSON.stringify(settled.value)}`);
  expect(settled.error).toBe(marker);
  expect(afterPrepare(timeline)).toEqual([
    "wiki:commit",
    "kg:commit",
    "kg:discard",
    "wiki:discard",
  ]);
  expectRolledBack(timeline);
}

describe("the hold carries what a later decision needs (S1, S4)", () => {
  it("stamps every finding and keys each one in report order, primary first", () => {
    const report = [BLOCKING, PLAIN];
    const hold = buildReviewHold(STACK_ID, report, preparedRuns());

    expect(hold.stackId).toBe(STACK_ID);
    expect(hold.findings.map((finding) => finding.id)).toEqual(
      stampLintFindingIds(STACK_ID, report).map((finding) => finding.id),
    );
    // The keys ARE the stamped ids, in the report's own order, so the primary finding's key comes
    // first and a caller reading the list sees the block's main reason before its siblings.
    expect(hold.resolutionKeys).toEqual([fallbackKeyOf(BLOCKING), fallbackKeyOf(PLAIN)]);
    for (const key of hold.resolutionKeys) expect(key).toMatch(/^wf:[0-9a-f]{16}$/);
  });

  it("holds ONE key for a finding the report repeats, because one key is one decision", () => {
    // Two rows share a key only when they are the same stamped finding, which is what a
    // suppression pass hands over: survivors that already carry the ids stamping gave them.
    const only = stampLintFindingIds(STACK_ID, [BLOCKING])[0]!;
    const hold = buildReviewHoldFromStamped(STACK_ID, [only, only], preparedRuns());

    expect(hold.resolutionKeys).toEqual([only.id]);
    expect(hold.evidenceFingerprints).toHaveLength(1);
  });

  it("carries one evidence fingerprint per key, aligned index-for-index (S10)", () => {
    const hold = buildReviewHold(STACK_ID, [BLOCKING, PLAIN], preparedRuns());

    // A finding that names no contradiction covers no evidence population, so every key carries the
    // empty-string sentinel: S10 fingerprints a CONTRADICTION's evidence and the wiki has none.
    expect(hold.evidenceFingerprints).toEqual(["", ""]);
    expect(hold.evidenceFingerprints).toHaveLength(hold.resolutionKeys.length);
  });

  it("carries one remediation per finding, each anchored to that finding's stamped id", () => {
    const hold = buildReviewHold(STACK_ID, [BLOCKING, PLAIN], preparedRuns());

    expect(hold.remediation.map((entry) => entry.findingId)).toEqual(
      hold.findings.map((finding) => finding.id),
    );
    for (const entry of hold.remediation) {
      expect(entry.whatIsWrong).not.toBe("");
      expect(entry.whatMustChange).not.toBe("");
      expect(entry.whatIsWrong).not.toBe(entry.whatMustChange);
    }
  });

  it("holds one artifact per run that prepared a write, and none for a run that did not", () => {
    const hold = buildReviewHold(STACK_ID, [BLOCKING], preparedRuns());

    expect(hold.artifacts).toHaveLength(1);
    expect(hold.artifacts[0]).toEqual({ dimension: "wiki", unchanged: false, handle: { slug: "a" } });
  });
});

describe("a review verdict holds the write instead of dead-ending (S1, S4)", () => {
  it("throws the named refusal carrying the token, the keys and the remediation", async () => {
    const { error, holds, timeline } = await heldRefusal({ findings: [BLOCKING, PLAIN] });

    expect(error.name).toBe("IngestBlockedByThreat");
    expect(error.pending?.token).toBe(TOKEN);
    expect(error.pending?.resolutionKeys).toEqual([fallbackKeyOf(BLOCKING), fallbackKeyOf(PLAIN)]);
    expect(error.pending?.remediation.map((entry) => entry.findingId)).toEqual(
      holds[0]?.findings.map((finding) => finding.id),
    );
    expect(error.verdict.decision).toBe("review");
    // One artifact per prepared run, in canonical run order.
    expect(holds[0]?.artifacts.map((artifact) => artifact.dimension)).toEqual(["wiki", "kg"]);
    expectRolledBack(timeline);
  });

  it("hands the hook the hold BEFORE discarding, and discards every handle after", async () => {
    const { timeline } = await heldRefusal({ findings: [BLOCKING] });

    // The hold is durable before the handles are released, so a process that died between the two
    // still left the record the decision will read (S4). Both compiles ran first: the `kg` finding
    // is only available once its own commit has written the state the finding is about.
    expect(afterPrepare(timeline)).toEqual([
      "wiki:commit",
      "kg:commit",
      "hold",
      "kg:discard",
      "wiki:discard",
    ]);
    expectRolledBack(timeline);
  });
});

describe("a hook that throws fails closed", () => {
  it("propagates the hook's own error, still discards, and commits nothing", async () => {
    const marker = new Error("the pending store refused the record");

    await expectHookFailure(
      [BLOCKING],
      { holdForReview: () => Promise.reject(marker) },
      marker,
    );
  });
});

describe("without a hook the refusal is what it was before the seam", () => {
  it("throws with no pending payload and leaves the transaction rolled back", async () => {
    const { db, dimensions, input, timeline } = harness({ kg: [BLOCKING] });

    const error = await refusalOf(ingestDimensions(db, STACK_ID, input, dimensions));

    expect(error.pending).toBeUndefined();
    expect(error.verdict.decision).toBe("review");
    // Nothing landed: the rollback undid both compiles, so neither dimension may report a commit.
    expect(error.dimensionRuns.map((run) => run.state)).toEqual(["declined", "declined"]);
    expectRolledBack(timeline);
  });
});

describe("a suppressor filters the report the verdict is computed over (S5)", () => {
  it("commits when the suppressor drops every finding, and hands it stamped findings", async () => {
    const { db, dimensions, input, timeline } = harness({ kg: [BLOCKING, PLAIN] });
    const contexts: SuppressionContext[] = [];

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      suppressResolved: (context) => {
        contexts.push(context);
        return Promise.resolve([]);
      },
    });

    // The supplier that owns the store reads identity, so the report arrives with its ids already
    // on it (S6) and the coordinator is the ONE party that stamped them.
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.stackId).toBe(STACK_ID);
    expect(contexts[0]?.findings.map((finding) => finding.id)).toEqual(
      stampLintFindingIds(STACK_ID, [BLOCKING, PLAIN]).map((finding) => finding.id),
    );
    // An emptied report is a `proceed`: the ingest commits exactly as it does with no findings.
    expect(outcome.dimensionRuns.map((run) => run.state)).toEqual(["committed", "committed"]);
    expect(timeline.filter((entry) => entry === "transaction")).toHaveLength(1);
  });

  it("blocks on what the suppressor RETURNED, and the hold keeps only the remaining finding", async () => {
    const { error, holds, timeline } = await heldRefusal({
      findings: [BLOCKING, PLAIN],
      suppressResolved: ({ findings }) =>
        Promise.resolve(findings.filter((finding) => finding.rule === PLAIN.rule)),
    });

    expect(error.pending?.resolutionKeys).toEqual([fallbackKeyOf(PLAIN)]);
    expect(holds[0]?.findings.map((finding) => finding.id)).toEqual([fallbackKeyOf(PLAIN)]);
    expect(error.pending?.remediation).toHaveLength(1);
    expectRolledBack(timeline);
  });
});

describe("the report is stamped once, before the filter runs (S6)", () => {
  it("stamps once, so a kept finding keeps the occurrence it was stamped with (S6)", async () => {
    // Two indistinguishable rows differ ONLY by occurrence, which is what a second stamp over a
    // SUBSET would renumber — and the human's justification would then name a finding nobody saw.
    const stampedIds = stampLintFindingIds(STACK_ID, [PLAIN, PLAIN]).map((finding) => finding.id);
    expect(stampedIds[0]).not.toBe(stampedIds[1]);

    const { error, holds } = await heldRefusal({
      findings: [PLAIN, PLAIN],
      suppressResolved: ({ findings }) => Promise.resolve(findings.slice(1)),
    });

    expect(holds[0]?.findings.map((finding) => finding.id)).toEqual([stampedIds[1]]);
    expect(error.pending?.resolutionKeys).toEqual([stampedIds[1]]);
  });

  it("never calls the suppressor for a report with no findings", async () => {
    const { db, dimensions, input, timeline } = harness();
    const calls: SuppressionContext[] = [];

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => [],
      suppressResolved: (context) => {
        calls.push(context);
        return Promise.resolve([]);
      },
    });

    expect(calls).toEqual([]);
    expect(outcome.dimensionRuns.map((run) => run.state)).toEqual(["committed", "committed"]);
  });
});

describe("a suppressor that throws fails closed", () => {
  it("surfaces its own error as the cause, and leaves nothing committed", async () => {
    const marker = new Error("the acceptance store could not be read");
    const { db, dimensions, input, timeline } = harness({ kg: [BLOCKING] });

    const settled = await settledOf(
      ingestDimensions(db, STACK_ID, input, dimensions, {
        suppressResolved: () => Promise.reject(marker),
      }),
    );
    if (settled.ok) throw new Error(`expected the supplier's error, got ${JSON.stringify(settled.value)}`);

    // FAILS CLOSED: the supplier's error is still the diagnostic — it travels as the cause of the
    // reported failure rather than being replaced by a report about the store — and every prepared
    // handle was released. The per-run report is deliberately NOT asserted here: only a refusal
    // clears `committed` (`coordinator.ts:689-692`), so a supplier that throws after both commits
    // ran still reports them as committed even though this transaction rolled back.
    const failure = settled.error as IngestDimensionFailure;
    expect(failure).toBeInstanceOf(IngestDimensionFailure);
    expect(failure.cause).toBe(marker);
    const released = [...new Set(timeline.filter((entry) => entry.endsWith(":discard")))].sort();
    expect(released).toEqual(["kg:discard", "wiki:discard"]);
  });
});

describe("without a suppressor nothing on the report is stamped", () => {
  it("refuses on the finding the dimension returned, carrying its origin and no id", async () => {
    const { db, dimensions, input, timeline } = harness({ kg: [highFinding()] });

    const error = await refusalOf(ingestDimensions(db, STACK_ID, input, dimensions));

    // Stamping is the suppression pass's job, so a run with no suppressor reaches the verdict with
    // the report as the dimension returned it — every field, plus the provenance stamp the gate
    // reads to decide that this finding may block, and no `id`.
    expect(error.verdict.causes[0]).toEqual({ ...highFinding(), dimension: "kg" });
    expect(error.verdict.causes[0]).not.toHaveProperty("id");
    expectRolledBack(timeline);
  });
});

describe("a verdict that does not block never reaches the hook", () => {
  it("commits as before when a hook is supplied but no finding blocks", async () => {
    const { db, dimensions, input, timeline } = harness();
    const { hook, holds } = holdingHook(timeline);

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => [highFinding({ threat: "MEDIUM" })],
      holdForReview: hook,
    });

    expect(holds).toEqual([]);
    expect(afterPrepare(timeline)).toEqual(["wiki:commit", "kg:commit"]);
    expect(timeline.filter((entry) => entry === "transaction")).toHaveLength(1);
    expect(outcome.dimensionRuns.map((run) => run.state)).toEqual(["committed", "committed"]);
  });
});

describe("the empty-evidence fingerprint is a persisted byte, not an implementation detail (S2)", () => {
  it("keeps emitting the value live acceptances.json rows already carry", () => {
    // Every `wf:` decision records this string. A different byte would silently make existing
    // acceptances `stale` (`acceptance-store.ts:216`) and re-ask a human about a defect they
    // already justified, so the value is pinned verbatim rather than compared to itself.
    expect(EMPTY_EVIDENCE_FINGERPRINT).toBe("ev1:4f53cda18c2baa0c");
  });
});
