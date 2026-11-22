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
 * asserted as "no commit and no transaction appears in it", which a row count cannot tell apart
 * from "opened, wrote and rolled back".
 *
 * ## Why the no-hook case is here rather than only in `test/lint-threat-blocking.test.ts`
 *
 * Refusing without a hook is a behaviour this change TOUCHES: the branch gained a second shape. Its
 * previous behaviour must stay observable exactly as it was — the prepared handles are discarded, no
 * transaction opens, and the refusal carries no pending payload at all — while the suite that pinned
 * it before this seam existed keeps passing unchanged as the outside check.
 */
import { describe, expect, it } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import { IngestBlockedByThreat, ingestDimensions, type IngestDimensionsOptions } from "./coordinator.js";
import {
  buildReviewHold,
  type HeldRun,
  type HoldForReview,
  type ReviewHold,
  type SuppressionContext,
  type SuppressResolved,
} from "./review-hold.js";
import type { Dimension, DimensionInput, DimensionName } from "./types.js";
import { contradictionKey, evidenceFingerprint } from "../linter/contradiction-key.js";
import { stampLintFindingIds } from "../linter/finding-id.js";
import type { Contradiction, LintResult } from "../linter/types.js";

/** A real Stack id, so the hold is built for the shape production builds it for. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** The token the injected hook answers with; the refusal must carry exactly this. */
const TOKEN = "res_01J0000000000000000000000A";

/** One disagreement, whose key is derived from both sides sorted (S7). */
const CONTRADICTION: Contradiction = {
  sides: [
    { identity: "assert:alpha-is-true", evidence: ["sources/a.md:1"] },
    { identity: "assert:alpha-is-false", evidence: ["sources/b.md:1"] },
  ],
};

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
  };
}

/** The finding that names a contradiction, so it resolves on the `cck:` key. */
const CONTRADICTED = highFinding({ contradiction: CONTRADICTION });

/** The finding that names none, so it resolves on its own `wf:` id (the S1 fallback). */
const PLAIN = highFinding({ rule: "empty-page", file: "sources/c.md", message: "the page says nothing" });

/** The stamped id of one finding on its own, which is its `wf:` fallback key. */
function fallbackKeyOf(finding: LintResult): string {
  return stampLintFindingIds(STACK_ID, [finding])[0].id;
}

/** Every call the fakes recorded, in order: `prepare`, `commit`, `discard`, `hold`, `transaction`. */
type Timeline = string[];

/** A dimension with no storage behind it that writes its calls into the shared timeline. */
function fakeDimension(name: DimensionName, timeline: Timeline): Dimension {
  return {
    name,
    prepare: async () => {
      timeline.push(`${name}:prepare`);
      return { unchanged: true, handle: { preparedBy: name } };
    },
    commit: async () => {
      timeline.push(`${name}:commit`);
      return { idempotencyKey: `${name}-idempotency`, summary: `${name} committed` };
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

/** Build one ingest's fixtures and the timeline every fake appends to. */
function harness(): Harness {
  const timeline: Timeline = [];
  return {
    db: countingDatabase(timeline),
    dimensions: [fakeDimension("wiki", timeline), fakeDimension("kg", timeline)],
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

/** Assert nothing was written: no dimension committed and no transaction was ever opened. */
function expectNoWrite(timeline: Timeline): void {
  expect(timeline.filter((entry) => entry.endsWith(":commit"))).toEqual([]);
  expect(timeline).not.toContain("transaction");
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
 * @param options - The findings the classifier reports, and the suppressor when a case supplies one.
 * @returns The refusal, the holds the hook received, and the timeline every fake appended to.
 */
async function heldRefusal(options: {
  readonly findings: readonly LintResult[];
  readonly suppressResolved?: SuppressResolved;
}): Promise<HeldRefusal> {
  const { db, dimensions, input, timeline } = harness();
  const { hook, holds } = holdingHook(timeline);
  const error = await refusalOf(
    ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => options.findings,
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
 * @param options - The coordinator options whose hook must throw.
 * @param marker - The error the hook throws, which must reach the caller unchanged.
 */
async function expectHookFailure(options: IngestDimensionsOptions, marker: Error): Promise<void> {
  const { db, dimensions, input, timeline } = harness();
  const settled = await settledOf(ingestDimensions(db, STACK_ID, input, dimensions, options));
  if (settled.ok) throw new Error(`expected the hook's error, got ${JSON.stringify(settled.value)}`);
  expect(settled.error).toBe(marker);
  expect(afterPrepare(timeline)).toEqual(["kg:discard", "wiki:discard"]);
  expectNoWrite(timeline);
}

describe("the hold carries what a later decision needs (S1, S4)", () => {
  it("stamps every finding and keeps its resolution key in report order, deduped, primary first", () => {
    const report = [CONTRADICTED, PLAIN, CONTRADICTED];
    const hold = buildReviewHold(STACK_ID, report, preparedRuns());

    expect(hold.stackId).toBe(STACK_ID);
    expect(hold.findings.map((finding) => finding.id)).toEqual(
      stampLintFindingIds(STACK_ID, report).map((finding) => finding.id),
    );
    // The primary finding's key first, then the fallback: the repeated contradiction is ONE
    // decision, so it contributes one key and not a second entry beside it.
    expect(hold.resolutionKeys).toEqual([contradictionKey(CONTRADICTION), fallbackKeyOf(PLAIN)]);
    expect(hold.resolutionKeys[0]).toMatch(/^cck:[0-9a-f]{16}$/);
    expect(hold.resolutionKeys[1]).toMatch(/^wf:[0-9a-f]{16}$/);
  });

  it("carries one evidence fingerprint per key, aligned index-for-index (S10)", () => {
    const hold = buildReviewHold(STACK_ID, [CONTRADICTED, PLAIN, CONTRADICTED], preparedRuns());

    // The contradiction's own fingerprint, and the sentinel for the `wf:` fallback: S10 concerns
    // contradictions, and a finding with none covers no evidence set to fingerprint.
    expect(hold.evidenceFingerprints).toEqual([evidenceFingerprint(CONTRADICTION), ""]);
    expect(hold.evidenceFingerprints).toHaveLength(hold.resolutionKeys.length);
  });

  it("carries one remediation per finding, each anchored to that finding's stamped id", () => {
    const hold = buildReviewHold(STACK_ID, [CONTRADICTED, PLAIN], preparedRuns());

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
    const hold = buildReviewHold(STACK_ID, [CONTRADICTED], preparedRuns());

    expect(hold.artifacts).toHaveLength(1);
    expect(hold.artifacts[0]).toEqual({ dimension: "wiki", unchanged: false, handle: { slug: "a" } });
  });
});

describe("a review verdict holds the write instead of dead-ending (S1, S4)", () => {
  it("throws the named refusal carrying the token, the keys and the remediation", async () => {
    const { error, holds, timeline } = await heldRefusal({ findings: [CONTRADICTED, PLAIN] });

    expect(error.name).toBe("IngestBlockedByThreat");
    expect(error.pending?.token).toBe(TOKEN);
    expect(error.pending?.resolutionKeys).toEqual([contradictionKey(CONTRADICTION), fallbackKeyOf(PLAIN)]);
    expect(error.pending?.remediation.map((entry) => entry.findingId)).toEqual(
      holds[0]?.findings.map((finding) => finding.id),
    );
    expect(error.verdict.decision).toBe("review");
    // One artifact per prepared run, in canonical run order.
    expect(holds[0]?.artifacts.map((artifact) => artifact.dimension)).toEqual(["wiki", "kg"]);
    expectNoWrite(timeline);
  });

  it("hands the hook the hold BEFORE discarding, and discards every handle after", async () => {
    const { timeline } = await heldRefusal({ findings: [CONTRADICTED] });

    // The hold is durable before the handles are released, so a process that died between the two
    // still left the record the decision will read (S4).
    expect(afterPrepare(timeline)).toEqual(["hold", "kg:discard", "wiki:discard"]);
    expectNoWrite(timeline);
  });
});

describe("a hook that throws fails closed", () => {
  it("propagates the hook's own error, still discards, and commits nothing", async () => {
    const marker = new Error("the pending store refused the record");

    await expectHookFailure(
      { classifyThreats: () => [CONTRADICTED], holdForReview: () => Promise.reject(marker) },
      marker,
    );
  });
});

describe("without a hook the refusal is what it was before the seam", () => {
  it("throws with no pending payload, still discards, and still opens no transaction", async () => {
    const { db, dimensions, input, timeline } = harness();

    const error = await refusalOf(
      ingestDimensions(db, STACK_ID, input, dimensions, { classifyThreats: () => [CONTRADICTED] }),
    );

    expect(error.pending).toBeUndefined();
    expect(error.verdict.decision).toBe("review");
    expect(afterPrepare(timeline)).toEqual(["kg:discard", "wiki:discard"]);
    expectNoWrite(timeline);
  });
});

describe("a suppressor filters the report the verdict is computed over (S5)", () => {
  it("commits when the suppressor drops every finding, and hands it stamped findings", async () => {
    const { db, dimensions, input, timeline } = harness();
    const contexts: SuppressionContext[] = [];

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => [CONTRADICTED, PLAIN],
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
      stampLintFindingIds(STACK_ID, [CONTRADICTED, PLAIN]).map((finding) => finding.id),
    );
    // An emptied report is a `proceed`: the ingest commits exactly as it does with no findings.
    expect(outcome.dimensionRuns.map((run) => run.state)).toEqual(["committed", "committed"]);
    expect(timeline.filter((entry) => entry === "transaction")).toHaveLength(1);
  });

  it("blocks on what the suppressor RETURNED, and the hold keeps only the remaining finding", async () => {
    const { error, holds, timeline } = await heldRefusal({
      findings: [CONTRADICTED, PLAIN],
      suppressResolved: ({ findings }) =>
        Promise.resolve(findings.filter((finding) => finding.rule === PLAIN.rule)),
    });

    expect(error.pending?.resolutionKeys).toEqual([fallbackKeyOf(PLAIN)]);
    expect(holds[0]?.findings.map((finding) => finding.id)).toEqual([fallbackKeyOf(PLAIN)]);
    expect(error.pending?.remediation).toHaveLength(1);
    expectNoWrite(timeline);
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
  it("propagates its own error, discards every handle, and commits nothing", async () => {
    const marker = new Error("the acceptance store could not be read");

    await expectHookFailure(
      { classifyThreats: () => [CONTRADICTED], suppressResolved: () => Promise.reject(marker) },
      marker,
    );
  });
});

describe("without a suppressor the verdict is computed on the classifier's own list", () => {
  it("keeps the very objects the classifier returned, as it did before the seam", async () => {
    const { db, dimensions, input, timeline } = harness();
    const high = highFinding();

    const error = await refusalOf(
      ingestDimensions(db, STACK_ID, input, dimensions, { classifyThreats: () => [high] }),
    );

    // Reference equality: no stamping and no filtering happened on this path, so a caller holding
    // its own finding object still receives that object in the verdict.
    expect(error.verdict.causes[0]).toBe(high);
    expect(afterPrepare(timeline)).toEqual(["kg:discard", "wiki:discard"]);
    expectNoWrite(timeline);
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
