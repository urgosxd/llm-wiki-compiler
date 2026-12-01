/**
 * @file test/services/ingest-job-per-dimension-steps.test.ts
 * @description The RED leg of `odd/tasks/per-dimension-compile-lint.md`: six transitions that give
 * each dimension its OWN compile state and its OWN lint step, with the job settling once after every
 * dimension's compile→lint sequence.
 *
 * ## Every case here is EXPECTED TO FAIL on this branch, and that is the deliverable
 *
 * No implementation exists yet. Phase 1 ships the specification and the test that will hold the
 * implementation to it; Phase 2 turns these green. Nothing here is skipped, `.todo`-ed or inverted to
 * pass: a red case that names its transition IS the anti-vacuity the assignment asks for ("a
 * transition without RED = the cost is unbounded").
 *
 * ## Why the record is read through a projection, and when that projection dies
 *
 * The members asserted below (`compile.dimensions[k]`, `lint.steps[k]`) do not exist on the wire
 * yet, so a typed read is a compile error, not a failing assertion — and `typecheck:tests` must stay
 * clean for the RED itself to be trustworthy. The record is therefore projected to an object tree and
 * addressed by member path: the assertions are runtime facts about a real job, and the SHAPE they
 * name is the shape `## Specs` S5 declares. Phase 2 deletes this projection and reads the typed
 * members; if the implemented shape differs from S5, these cases are what notices.
 *
 * ## What "no live linter" means for what is asserted here
 *
 * The human's correction (`L5` in the document) forbids a live lint RESULT: findings land at settle,
 * written once, with the meanings they already have. What travels live is the STEP — `pendiente` /
 * `running` / `complete`, or `no-ejecutado` on a skip — and a step that has not arrived carries NO
 * count member at all, so "aún no llegó" can never be drawn as "no corrió" and never as a zero.
 *
 * The harness is `test/fixtures/ingest-job-run.ts`, the one definition of how a job runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dimensionNamed,
  jobOf,
  releaseScratchRoots,
  runJob,
  runJobWith,
  stub,
  type JobRunContext,
} from "../fixtures/ingest-job-run.js";
import type { Dimension } from "../../packages/wiki/src/dimensions/types.js";

/** One record as a reader sees it: an object tree, addressed by member path. */
type Projected = Readonly<Record<string, unknown>>;

/**
 * The job, as an object tree.
 *
 * @param job - What the registry answered.
 * @returns The record, or a named failure instead of a vague one.
 */
function projected(job: unknown): Projected {
  expect(job, "the registry lost the job").toBeDefined();
  return job as Projected;
}

/**
 * The value at one member path, or `undefined` when any step of that path is absent.
 *
 * Absence must stay distinguishable from a present-but-undefined member at every level, which is why
 * a non-object anywhere on the path answers `undefined` rather than throwing.
 *
 * @param record - The value to walk into.
 * @param path - Member names, outermost first.
 * @returns The value found, or `undefined`.
 */
function at(record: unknown, ...path: readonly string[]): unknown {
  let cursor: unknown = record;
  for (const member of path) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Projected)[member];
  }
  return cursor;
}

/** The per-dimension lint step statuses that mean "triggered, no result yet". */
const NOT_ARRIVED = ["pendiente", "running"];

/**
 * One dimension's per-dimension compile state, or a named failure instead of a vague one.
 *
 * Tr1 and Tr2 differ in what they assert ABOUT this object, never in how they find it, so the
 * lookup exists once.
 *
 * @param job - The record, as an object tree.
 * @param dimension - The dimension whose compile state is required.
 * @returns The state object.
 */
function compileStateOf(job: Projected, dimension: string): Projected {
  const state = at(job, "compile", "dimensions", dimension, "state");
  expect(state, `compile.dimensions.${dimension}.state`).toBeDefined();
  return state as Projected;
}

/**
 * A `kg` double that reads the LIVE record from inside its own post-compile step.
 *
 * `afterCommit` is the instant this harness can place exactly: the dimension's own write has
 * completed and its own report has not been folded yet. What the record shows THERE is the
 * transition Tr3 declares, and a settled record cannot answer the same question — by then every
 * intermediate value is gone. It travels on the COMMITTED WRITE, which is where
 * `runProjections` (`packages/wiki/src/dimensions/projections.ts:73`) picks it up, not on the
 * dimension object itself.
 *
 * @param context - The run's own registry, and the id it is writing under.
 * @param snapshots - Where each observation lands, in run order.
 * @returns The dimension double.
 */
function kgObservedBy(context: JobRunContext, snapshots: Projected[]): Dimension {
  return {
    ...dimensionNamed("kg"),
    commit: async () => ({
      idempotencyKey: "kg:key",
      summary: "kg committed",
      afterCommit: async () => {
        snapshots.push(projected(context.registry.get(context.jobId)));
        return { writeStatus: "created" as const };
      },
    }),
  };
}

beforeEach(() => {
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("Tr1 — per-dimension compile start", () => {
  it("records when each dimension's own compile started, and the step it reached", async () => {
    const job = projected(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg")])));

    const state = compileStateOf(job, "kg");
    expect(typeof at(state, "startedAt"), "compile.dimensions.kg.state.startedAt").toBe("string");
    expect(typeof at(state, "stage"), "compile.dimensions.kg.state.stage").toBe("string");
  }, 30_000);
});

describe("Tr2 — per-dimension compile end", () => {
  it("records when each dimension's own compile ended, never before its own start", async () => {
    const job = projected(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg")])));

    const state = compileStateOf(job, "kg");
    const endedAt = at(state, "endedAt");
    expect(typeof endedAt, "compile.dimensions.kg.state.endedAt").toBe("string");
    const startedAt = at(state, "startedAt");
    expect(typeof startedAt, "compile.dimensions.kg.state.startedAt").toBe("string");
    expect(
      Date.parse(String(endedAt)) >= Date.parse(String(startedAt)),
      `${String(startedAt)} → ${String(endedAt)}`,
    ).toBe(true);
  }, 30_000);
});

describe("Tr3 — the per-dimension lint trigger", () => {
  it("shows the kg lint step as a named, live state while the run is still going", async () => {
    const snapshots: Projected[] = [];
    await runJobWith((_root, context) => [
      dimensionNamed("wiki"),
      kgObservedBy(context, snapshots),
    ]);

    expect(snapshots.length, "no observation was taken during the run").toBeGreaterThan(0);
    const live = snapshots[snapshots.length - 1];
    const status = at(live, "lint", "steps", "kg", "status");
    expect(
      [...NOT_ARRIVED, "complete"],
      `lint.steps.kg.status was ${JSON.stringify(status)}`,
    ).toContain(status);

    // S2, in the direction that matters while the run is live: a step that has NOT arrived carries no
    // count member at all, so no reader can draw a provisional zero from it.
    if (NOT_ARRIVED.includes(String(status))) {
      expect(
        at(live, "lint", "byDimension", "kg"),
        "a pending step must carry no counts",
      ).toBeUndefined();
    } else {
      expect(at(live, "lint", "byDimension", "kg"), "an arrived step brings its counts").toBeDefined();
    }
  }, 30_000);
});

describe("Tr4 — the lint arrival lands before the settle", () => {
  it("settles with every dimension's lint step complete, and the findings in the settled payload", async () => {
    const job = projected(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg")])));

    expect(at(job, "lint", "steps", "kg", "status")).toBe("complete");
    expect(at(job, "lint", "steps", "wiki", "status")).toBe("complete");
    // The findings are where they already are, written at settle, with their meanings unchanged.
    expect(typeof at(job, "lint", "findingCount")).toBe("number");
    expect(at(job, "lint", "byDimension", "kg", "measurement", "status")).toBe("complete");
  }, 30_000);
});

describe("D1 — the wiki's lint runs AFTER the wiki's compile", () => {
  it("finishes the wiki's lint only once that dimension's compile has ended", async () => {
    const job = projected(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg")])));

    const compileEndedAt = at(job, "compile", "dimensions", "wiki", "state", "endedAt");
    const lintEndedAt = at(job, "lint", "steps", "wiki", "endedAt");
    expect(typeof compileEndedAt, "compile.dimensions.wiki.state.endedAt").toBe("string");
    expect(typeof lintEndedAt, "lint.steps.wiki.endedAt").toBe("string");
    // THE ORDER, and the reason this case exists: the wiki's own linter must judge the pages this
    // run's compile produced. A regression to the old site (the ingest transaction's `afterCommit`)
    // finishes the walk BEFORE the compile ends, and this comparison is what fails.
    expect(
      Date.parse(String(lintEndedAt)) >= Date.parse(String(compileEndedAt)),
      `lint ended ${String(lintEndedAt)}, compile ended ${String(compileEndedAt)}`,
    ).toBe(true);
  }, 30_000);
});

describe("Tr5 — the skip transitions", () => {
  it("settles a failed KG compile as a rollback, and names the lint that never ran", async () => {
    const settlement = await runJob([
      dimensionNamed("wiki"),
      dimensionNamed("kg", { commitError: new Error("kg compile failed") }),
    ]);
    const job = projected(jobOf(settlement));

    // S5.a as RESCOPED (doc L11): the reachable state is the ROLLBACK, and its facts are four.
    // 1) the ingest failed — the transaction rolled back as a unit, so nothing was written;
    expect(at(job, "ingest", "status")).toBe("failed");
    // 2) that dimension is reported FAILED, never as having no changes;
    const kg = (at(job, "dimensions") as readonly Projected[] | undefined)?.find(
      (outcome) => at(outcome, "name") === "kg",
    );
    expect(at(kg, "status")).toBe("failed");
    // 3) the compile half never started, and says so instead of staying `queued`;
    expect(["skipped", "busy"]).toContain(at(job, "compile", "status"));
    // 4) that dimension's own lint never ran, and the refusal is NAMED with its reason — never a
    //    zero, never silence, and never `pendiente` on a job that is over.
    const step = at(job, "lint", "steps", "kg");
    expect(step, "lint.steps.kg").toBeDefined();
    expect(at(step, "status")).toBe("no-ejecutado");
    expect(at(step, "reason")).toBe("compile-failed");

    // THE FACT, NOT THE ABSENCE OF A THROW: the failure was a real rollback of a transaction that was
    // attempted, not a run that quietly did nothing. `MAX_TX_ATTEMPTS` is 2, so a failure that was
    // retried and then reported shows exactly two attempted transactions.
    expect(stub.counted.transactions).toBe(2);
    // ...and no dimension is reported as having written anything, which is what a rollback means.
    const outcomes = (at(job, "dimensions") as readonly Projected[] | undefined) ?? [];
    expect(outcomes.every((outcome) => at(outcome, "status") !== "succeeded")).toBe(true);
    const kgState = at(job, "compile", "dimensions", "kg", "state");
    expect(at(kgState, "status")).toBe("failed");
    // NOT MEASURED HERE, by design: that the ingest's rows SURVIVE a failed KG compile is the
    // DEFERRED feature's fact (a KG compile phase after the ingest, doc L10/L11). On this state the
    // rows are rolled back with the transaction, so asserting survival here would assert a lie.
  }, 30_000);
});

describe("Tr6 — the structural message", () => {
  it("carries the per-dimension compile numbers as fields, and keeps the message as prose", async () => {
    const job = projected(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg")])));

    const counts = at(job, "compile", "dimensions", "wiki", "counts");
    expect(counts, "compile.dimensions.wiki.counts").toBeDefined();
    for (const member of ["compiled", "skipped", "deleted", "concepts", "pages", "errors"]) {
      expect(typeof at(counts, member), `counts.${member} is a NUMBER`).toBe("number");
    }
    // PRESERVE: the prose line stays prose. Structure travels in the fields above, never in this.
    expect(typeof at(job, "compile", "message")).toBe("string");
  }, 30_000);

  it("zeroes NO dimension that did not count anything: an absent `counts` is not a zero", async () => {
    const job = projected(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg")])));

    // The KG's own compile is its graph write, which counts nothing: a `counts` of zeros there would
    // be a measurement nobody made, so the member is ABSENT and a reader can tell the two apart.
    const kg = at(job, "compile", "dimensions", "kg");
    expect(kg, "compile.dimensions.kg").toBeDefined();
    expect(Object.hasOwn(kg as Projected, "counts"), "kg.counts must be absent").toBe(false);
    expect(at(kg, "counts")).toBeUndefined();
  }, 30_000);
});
