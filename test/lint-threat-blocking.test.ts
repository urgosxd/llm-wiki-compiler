/**
 * @file test/lint-threat-blocking.test.ts
 * @description T4 of `odd/tasks/lint-threat-tiers.md` (S6, S11): a `review` verdict makes the wiki
 * ingest NOT complete, and the refusal WRITES NOTHING.
 *
 * ## Why the assertions are recorders and not row counts
 *
 * "Writes nothing" is the half of the requirement a row count proves weakly. A transactional write
 * that rolled back also leaves no rows, so a count of rows cannot tell "never opened a transaction"
 * from "opened one, wrote, and rolled it back" - and the second is the failure this file exists for:
 * a refusal that has already written. So the fake `DatabaseHandle` below counts the calls the
 * coordinator makes on it, each fake dimension records whether its `commit` ever ran, and the
 * refusal is asserted as "no commit ran and no transaction was opened" rather than as an absence of
 * rows. `DatabaseHandle` is a structural interface - `execute` and `transaction` - so a recorder
 * satisfies it with no cast and no database.
 *
 * ## Why the blocking producer is a fixture, and why it is reported by the KG
 *
 * A production rule DOES declare a `HIGH` threat today - `kg.relationship-cycle` over the stored
 * graph - but it is not what this file drives, and the contradiction engine once expected to be the
 * first producer still has no pair source. What the blocking mechanism needs is ONE input both
 * dimensions can be handed, so it is proven here by `fixture-high-threat`, a rule name that exists
 * ONLY in this file. The last case scans the wiki sources for that name, which keeps the fixture
 * honest: the day it appears there, this file is no longer proving a fixture.
 *
 * ## Why the same fixture is PROVEN not to block when the wiki reports it
 *
 * The human's rule is that the wiki dimension has no blocking tier: its findings are `LOW` unless a
 * fixture declares otherwise, and only the KG can report a `HIGH`. So the fixture is driven through BOTH dimensions -
 * a `wiki` run that reports it must still commit, and a `kg` run that reports it must still refuse -
 * because a blocking branch that fires on the wiki side is the defect, and a test that only ever
 * asks one dimension cannot tell the two apart.
 *
 * ## Why the non-blocking cases are here rather than in a rule's own suite
 *
 * Not blocking is the human's requirement, not an implementation detail: a `MEDIUM` threat still
 * completes the ingest and still commits. Both spellings of "non-blocking" are pinned - a rule that
 * declares `threat: "MEDIUM"`, and an `error` finding that declares nothing and takes the default
 * (`@repo/foundation`'s `threatOf`, `LOW` at every severity since
 * `odd/tasks/high-blocks-and-quarantine.md` S1) - because the second is what every shipped rule
 * produces.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DatabaseHandle, Threat } from "@repo/foundation";
import {
  INGEST_BLOCKED_BY_THREAT_MESSAGE,
  IngestBlockedByThreat,
  IngestDimensionFailure,
  ingestDimensions,
} from "../packages/wiki/src/dimensions/coordinator.js";
import type {
  Dimension,
  DimensionInput,
  DimensionName,
} from "../packages/wiki/src/dimensions/types.js";
import type { LintResult } from "../packages/wiki/src/linter/types.js";

/** A real Stack id, so the fake handle is handed what production hands a real one. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** The rule name that produces the blocking class. It exists in this file and nowhere else (S11). */
const FIXTURE_HIGH_THREAT = "fixture-high-threat";

/** The yellow sibling: a finding that declares the medium class explicitly. */
const FIXTURE_MEDIUM_THREAT = "fixture-medium-threat";

/**
 * One fixture finding.
 *
 * @param rule - The fixture rule's name, which is also the identity the causes are asserted against.
 * @param threat - The declared class; omitted means "take the default for my severity".
 * @returns A finding shaped like the wiki lint surface produces.
 */
function fixtureFinding(rule: string, threat?: Threat): LintResult {
  return {
    rule,
    severity: "error",
    file: "sources/fixture.md",
    message: `${rule} says so`,
    ...(threat === undefined ? {} : { threat }),
  };
}

/** What the fake handle recorded. Both counters must stay at zero for a refusal. */
interface DatabaseRecord {
  /** How many transactions were opened. */
  transactions: number;
  /** How many statements were issued. */
  statements: number;
}

/**
 * A `DatabaseHandle` that records instead of writing.
 *
 * @param record - The counters to increment, read by the caller afterwards.
 * @returns A handle `ingestDimensions` cannot tell from a real one.
 */
function recordingDatabase(record: DatabaseRecord): DatabaseHandle {
  const handle: DatabaseHandle = {
    execute: () => {
      record.statements += 1;
      return Promise.resolve([] as never);
    },
    transaction: <T>(run: (tx: DatabaseHandle) => Promise<T>): Promise<T> => {
      record.transactions += 1;
      return run(handle);
    },
  };
  return handle;
}

/** The two facts a dimension records about its own write, by dimension name. */
interface DimensionRecord {
  /** Dimensions whose `commit` ran, in call order. */
  readonly commits: DimensionName[];
  /** Dimensions whose `discard` ran, in call order. */
  readonly discards: DimensionName[];
}

/**
 * A dimension that prepares a handle, records what the coordinator asked it to do, and reports the
 * findings its own lint produced over the state its commit wrote.
 *
 * @param name - Which dimension this is.
 * @param record - The recorder to append to.
 * @param findings - What this dimension's run reports, or `undefined` for a clean run.
 * @returns A dimension satisfying the port, with no storage behind it.
 */
function recordingDimension(
  name: DimensionName,
  record: DimensionRecord,
  findings?: readonly LintResult[],
): Dimension {
  return {
    name,
    prepare: () => Promise.resolve({ unchanged: false, handle: { dimension: name } }),
    commit: () => {
      record.commits.push(name);
      return Promise.resolve({
        idempotencyKey: `${name}-key`,
        summary: `${name} committed`,
        ...(findings === undefined ? {} : { findings }),
      });
    },
    discard: () => {
      record.discards.push(name);
      return Promise.resolve();
    },
    forget: () => Promise.resolve(),
  };
}

/** One ingest's fixtures: the handle, the recorder, the dimensions, and the input they share. */
interface Harness {
  readonly record: DatabaseRecord;
  readonly db: DatabaseHandle;
  readonly dimensions: readonly Dimension[];
  readonly wanted: DimensionRecord;
  readonly input: DimensionInput;
}

/**
 * Build one ingest's fixtures, fresh per case.
 *
 * @param reports - What each dimension's own lint reports over the state its commit wrote, keyed by
 * dimension name. A dimension left out of the map is a clean run.
 * @returns The harness a case drives.
 */
function harness(reports: Partial<Record<DimensionName, readonly LintResult[]>> = {}): Harness {
  const record: DatabaseRecord = { transactions: 0, statements: 0 };
  const wanted: DimensionRecord = { commits: [], discards: [] };
  return {
    record,
    db: recordingDatabase(record),
    dimensions: [
      recordingDimension("wiki", wanted, reports.wiki),
      recordingDimension("kg", wanted, reports.kg),
    ],
    wanted,
    input: {
      source: "sources/fixture.md",
      title: "Fixture",
      document: "# Fixture\n",
      body: "Fixture\n",
    },
  };
}

/**
 * Run the ingest and return the refusal it produced.
 *
 * @param run - The promise `ingestDimensions` returned.
 * @returns The refusal, narrowed, so the assertions read the verdict rather than a message.
 * @throws When the run did NOT refuse, which is the failure the caller's case exists for.
 */
async function refusalOf(run: Promise<unknown>): Promise<IngestBlockedByThreat> {
  const settled = await run.then(
    (outcome) => ({ refused: false as const, outcome }),
    (error: unknown) => ({ refused: true as const, error }),
  );
  if (!settled.refused) {
    throw new Error(`expected a refusal, the ingest completed with ${JSON.stringify(settled.outcome)}`);
  }
  if (!(settled.error instanceof IngestBlockedByThreat)) {
    throw new Error(`expected an IngestBlockedByThreat, received ${String(settled.error)}`);
  }
  return settled.error;
}

describe("a KG-origin HIGH refuses the ingest (S6, S11)", () => {
  it("rejects with the named refusal, and the verdict names the fixture finding alone", async () => {
    const high = fixtureFinding(FIXTURE_HIGH_THREAT, "HIGH");
    const { db, dimensions, input } = harness({ kg: [high] });

    const error = await refusalOf(ingestDimensions(db, STACK_ID, input, dimensions));

    // The declared string, character for character, and the same string on the error itself.
    expect(INGEST_BLOCKED_BY_THREAT_MESSAGE).toBe(
      "ingest blocked: a high threat requires human review",
    );
    // The sentence is NOT that constant here: the fixture carries no provenance, so the refusal is
    // STRUCTURAL and says so — it names the rule and the exits a token could not offer, and it mints
    // nothing (`odd/tasks/wiki-hold-structural-refusal.md` S1, S2). The constant stays the HELD
    // refusal's wording, which `wiki-hold-path-proof.test.ts` pins over the live route.
    expect(error.message).toContain(FIXTURE_HIGH_THREAT);
    expect(error.message).toContain("accept_finding");
    expect(error.pending).toBeUndefined();
    // The refusal reuses the existing failure record rather than adding a second one (S6).
    expect(error).toBeInstanceOf(IngestDimensionFailure);
    expect(error.verdict.decision).toBe("review");
    // The cause is NAMED: the one finding the graph dimension reported.
    expect(error.verdict.causes.map((cause) => cause.rule)).toEqual([FIXTURE_HIGH_THREAT]);
  });

  it("leaves nothing committed: both dimensions report declined and release their handles", async () => {
    const { db, record, wanted, dimensions, input } = harness({
      kg: [fixtureFinding(FIXTURE_HIGH_THREAT, "HIGH")],
    });

    const error = await refusalOf(ingestDimensions(db, STACK_ID, input, dimensions));

    // The refusal is the transaction's own rollback, so nothing may be reported as committed.
    expect(error.dimensionRuns.map((run) => run.state)).toEqual(["declined", "declined"]);
    expect(wanted.discards).toEqual(["kg", "wiki"]);
    expect(record.transactions).toBe(1);
  });
});

describe("a wiki-origin HIGH does not block: the wiki has no blocking tier", () => {
  it("reports the finding and still commits both dimensions", async () => {
    const { db, record, wanted, dimensions, input } = harness({
      wiki: [fixtureFinding(FIXTURE_HIGH_THREAT, "HIGH")],
    });

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions);

    // The finding was REPORTED by the wiki run (S4): the linter still runs, and its finding reached
    // the fold. What it may not do is decide the run, whatever tier it declares.
    expect(outcome.dimensionRuns.map((run) => run.state)).toEqual(["committed", "committed"]);
    expect(wanted.commits).toEqual(["wiki", "kg"]);
    expect(wanted.discards).toEqual([]);
    expect(record.transactions).toBe(1);
    expect([...outcome.summaries.keys()]).toEqual(["wiki", "kg"]);
  });
});

describe("a classifier's finding is wiki-origin: reported, never blocking", () => {
  it("completes and commits when the classifier reports a HIGH", async () => {
    const run = await completedIngest(() => [fixtureFinding(FIXTURE_HIGH_THREAT, "HIGH")]);

    // The classifier IS the wiki linter's output, so its findings are wiki-origin too: they flow
    // into the report and cannot form a verdict.
    expect(run.commits).toEqual(["wiki", "kg"]);
    expect(run.discards).toEqual([]);
    expect(run.transactions).toBe(1);
    expect(run.dimensionStates).toEqual(["committed", "committed"]);
  });
});

describe("a classifier that throws is a failure, not a refusal", () => {
  it("rejects with the classifier's own error, and still discards every prepared write", async () => {
    const { db, record, wanted, dimensions, input } = harness();
    const marker = new Error("fixture classifier exploded");

    const settled = await ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => {
        throw marker;
      },
    }).then(
      (outcome) => ({ rejected: false as const, outcome }),
      (error: unknown) => ({ rejected: true as const, error }),
    );

    if (!settled.rejected) {
      throw new Error(
        `expected the classifier's error, the ingest completed with ${JSON.stringify(settled.outcome)}`,
      );
    }
    // The ORIGINAL error, unchanged and unwrapped. A classifier that threw reached NO verdict, so
    // there is nothing to attach one to: a refusal here would be a refusal with no reason, and the
    // diagnostic the caller needs is the classifier's own error, not a report about it.
    expect(settled.error).toBe(marker);
    // A throwing `prepare` already discards what the other dimensions prepared; a throwing
    // classifier must leave the run in the same state, or the handles `prepare` allocated outside
    // the transaction leak.
    expect(wanted.discards).toEqual(["kg", "wiki"]);
    expect(wanted.commits).toEqual([]);
    expect(record.transactions).toBe(0);
  });
});

/** What a run that must NOT be refused recorded, in the terms the yellow-tier cases assert. */
interface CompletedRun {
  /** Dimensions whose `commit` ran, in call order. */
  readonly commits: DimensionName[];
  /** Dimensions whose `discard` ran: a completed run discards nothing. */
  readonly discards: DimensionName[];
  /** How many transactions were opened. */
  readonly transactions: number;
  /** What each dimension reported about itself, in canonical run order. */
  readonly dimensionStates: readonly string[];
  /** Dimensions that produced a summary. */
  readonly summaries: readonly string[];
}

/**
 * Run one ingest that must COMPLETE, and report what it recorded.
 *
 * The option is omitted entirely when no classifier is given, rather than passed as `undefined`:
 * "no classifier" is the default path this suite pins, and it has to be the path a caller that
 * passes nothing actually takes.
 *
 * @param classifyThreats - The classifier to inject, or `undefined` to omit the option.
 * @returns The facts the completed path leaves behind.
 */
async function completedIngest(
  classifyThreats?: (input: DimensionInput) => readonly LintResult[],
): Promise<CompletedRun> {
  const { db, record, wanted, dimensions, input } = harness();
  const options = classifyThreats === undefined ? {} : { classifyThreats };
  const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, options);
  return {
    commits: wanted.commits,
    discards: wanted.discards,
    transactions: record.transactions,
    dimensionStates: outcome.dimensionRuns.map((runState) => runState.state),
    summaries: [...outcome.summaries.keys()],
  };
}

describe("a non-blocking threat does not block", () => {
  it("completes and commits for a finding that declares MEDIUM", async () => {
    const run = await completedIngest(() => [fixtureFinding(FIXTURE_MEDIUM_THREAT, "MEDIUM")]);

    // The observable effect, not just "no throw": the transaction ran once and BOTH dimensions
    // reported a commit, which is what a reintroduced blocking branch would take away.
    expect(run.commits).toEqual(["wiki", "kg"]);
    expect(run.discards).toEqual([]);
    expect(run.dimensionStates).toEqual(["committed", "committed"]);
    expect(run.summaries).toEqual(["wiki", "kg"]);
    expect(run.transactions).toBe(1);
  });

  it("completes and commits for an error-severity finding left at its default", async () => {
    // No `threat` field at all: the default is LOW at every severity, and every shipped rule looks
    // like this, so a default that blocked would refuse every ingest in production.
    const run = await completedIngest(() => [fixtureFinding(FIXTURE_MEDIUM_THREAT)]);

    expect(run.commits).toEqual(["wiki", "kg"]);
    expect(run.transactions).toBe(1);
    expect(run.summaries).toEqual(["wiki", "kg"]);
  });
});

describe("no classifier means today's behaviour", () => {
  it("completes and commits exactly as before the option existed", async () => {
    const run = await completedIngest();

    expect(run.commits).toEqual(["wiki", "kg"]);
    expect(run.discards).toEqual([]);
    expect(run.transactions).toBe(1);
  });
});

describe("the blocking producer is a fixture, not a production rule (S11)", () => {
  it("finds no non-test file under packages/wiki/src naming the fixture rule", async () => {
    // The tree a production rule lives in. A test file is not a rule, so its fixture may name
    // anything it needs; every OTHER `.ts` file here may not.
    const tree = path.resolve("packages/wiki/src");
    const entries = await readdir(tree, { recursive: true, withFileTypes: true });
    const rules = entries.filter(
      (entry) =>
        entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"),
    );

    const offenders: string[] = [];
    for (const entry of rules) {
      const file = path.join(entry.parentPath, entry.name);
      if ((await readFile(file, "utf8")).includes(FIXTURE_HIGH_THREAT)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }

    // A scan over no files would pass forever, which is the vacuous form of this pin.
    expect(rules.length).toBeGreaterThan(0);
    // The file list, not a match count: a failure names the file that stopped being a fixture.
    expect(offenders, `production file(s) naming the fixture rule:\n${offenders.join("\n")}`).toEqual(
      [],
    );
  });
});
