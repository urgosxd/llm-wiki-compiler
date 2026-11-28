/**
 * @file src/dimensions/wiki/lint-after-compile.test.ts
 * @description S1-S5 of `odd/tasks/wiki-lint-after-compile.md`: the wiki dimension runs its
 * document lint from its own `commit`, after its writes, and the run reports what it found.
 *
 * ## Why the whole run, and not the dimension alone
 *
 * `createWikiStoreDimension` is the producer under test, but what S1 asks for is a REPORT a caller
 * can read, and that report only exists after the coordinator folded whatever the committed
 * dimensions returned. So every case drives the ingest service — the row authority's own entry,
 * `ingestSourceWithDimensions` — and reads `outcome.lint`, its per-dimension report and the write it
 * resolved. A narrower test over `commit` would prove an array was built and nothing about whether
 * it survived the fold, which is the half that was missing.
 *
 * ## Why the payload is read through JSON
 *
 * `IngestLintObservation.findings` is declared `readonly LintResult[]`, and `LintResult` has no
 * `dimension` field: the stamp is added at runtime by the coordinator's `recordCommit`. A client
 * receives that stamp, and S5 is exactly "a client can tell a wiki finding from a `kg` one", so the
 * assertion reads the serialized report the way a client does instead of compiling against a
 * declared shape that cannot spell the field.
 *
 * ## Why one case supplies an empty classifier
 *
 * Before this change the document's one rule was reported by the DEFAULT classifier the ingest
 * service installed for the dimension authority, so a case that supplies no run options passes with
 * or without the producer this feature adds — a test that cannot fail, and therefore proves nothing.
 * The case that can fail supplies `classifyThreats: () => []`, a caller saying its classifier found
 * nothing, and requires the finding to be reported anyway: that IS the requirement, the wiki lints
 * after its compile whatever the caller's classifier said. The no-options case stays beside it as
 * the regression pin for a SECOND producer, because one document with one marker must not report it
 * twice once both paths can see it.
 *
 * ## Why the graph lane is a double
 *
 * This file measures the WIKI lane's post-compile report. The graph lane needs to prepare, commit
 * and take its turn in the fold, and nothing here may depend on a provider call or on `kg`
 * behaviour, which S6 forbids moving. The double therefore writes nothing and reports nothing, and
 * what it adds is measured through the run's own per-dimension report, so "both lanes reached the
 * committed state" is observed rather than assumed.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../../../../../test/fixtures/stack-harness.js";
import { ingestSourceWithDimensions, type IngestSourceOutcome } from "../../services/ingest/service.js";
import { makeProject, portOf, removeScratch } from "../../services/ingest/service.fixtures.js";
import type { Dimension } from "../types.js";
import { createWikiStoreDimension } from "./database.js";

/** The one rule id the marked document earns; the producer's own constant is not exported. */
const MALFORMED_RULE = "malformed-claim-citation";

/** Long enough to clear the ingest floor, and carrying one citation the grammar cannot parse. */
const MARKED = "A document long enough to clear the ingest floor. Prose. ^[source.md:abc]\n";

/** The same length, and nothing the citation grammar objects to. */
const CLEAN = "A document long enough to clear the ingest floor. Prose. Nothing marked here.\n";

/** Every scratch directory this suite created, removed in teardown so no state survives. */
afterEach(removeScratch);

/** One finding of the report, as a client receives it: the shape plus the runtime stamp. */
interface ReportedFinding {
  readonly rule: string;
  readonly file: string;
  readonly dimension?: string;
}

/**
 * A graph lane that commits and reports nothing.
 *
 * @returns A dimension satisfying the port under the name `kg`.
 */
function graphLane(): Dimension {
  return {
    name: "kg",
    prepare: async () => ({ unchanged: false, handle: {} }),
    commit: async () => ({ idempotencyKey: "kg:test-lane", summary: "kg:reported-nothing" }),
    discard: async () => undefined,
    forget: async () => undefined,
  };
}

/**
 * The two lanes one ingest runs through, bound to the Stack and projection root under test.
 *
 * @param harness - The provisioned Stack both lanes would write to.
 * @param root - Projection root the wiki lane writes its markdown into.
 * @returns The dimensions, in the order the caller composes them (the coordinator re-orders).
 */
function lanes(harness: KgPostgresHarness, root: string): readonly Dimension[] {
  return [createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root }), graphLane()];
}

/**
 * Both lanes' verdicts, in canonical order, as the run reported them.
 *
 * The wiki lane is the shipped dimension and records nothing itself, so its state is read from the
 * run's own report rather than from a recorder inside a factory this file does not own.
 *
 * @param outcome - What one ingest reported.
 * @returns One `[name, status]` pair per lane.
 */
function laneStates(outcome: IngestSourceOutcome): readonly (readonly [string, string])[] {
  return (outcome.dimensions ?? []).map((dimension) => [dimension.name, dimension.status]);
}

/**
 * Ingest one document through the row authority, with an optional caller classifier.
 *
 * @param harness - The provisioned Stack the run writes to.
 * @param project - The scratch project root and the source to ingest.
 * @param classifyThreats - The caller's classifier, or omitted to take the path a caller that says
 *   nothing takes.
 * @returns What the ingest service reported.
 */
async function ingest(
  harness: KgPostgresHarness,
  project: { readonly root: string; readonly source: string },
  classifyThreats?: () => readonly never[],
): Promise<IngestSourceOutcome> {
  return ingestSourceWithDimensions(
    project.root,
    project.source,
    undefined,
    process.env,
    { stackId: harness.stackId },
    portOf(...lanes(harness, project.root)),
    classifyThreats === undefined ? {} : { classifyThreats },
  );
}

/**
 * The report's findings, read through JSON, which is how a client receives the runtime stamp.
 *
 * @param outcome - What one ingest reported.
 * @returns Every finding of the observation, stamps included.
 */
function reported(outcome: IngestSourceOutcome): readonly ReportedFinding[] {
  return JSON.parse(JSON.stringify(outcome.lint?.findings ?? [])) as ReportedFinding[];
}

/** The probe that decides whether this environment can answer the question at all. */
const provisioned = await wikiReachable("wiki-lint-after-compile");

describe.skipIf(!provisioned)("the wiki lint runs after its compile (S1, S2, S3)", () => {
  it("reports the compiled document's finding even when the caller's classifier reports nothing", async () => {
    const { harness, release } = await provisionStack("wiki-lint-red");
    try {
      const project = await makeProject(MARKED, "marked.md");

      const outcome = await ingest(harness, project, () => []);

      // RED before the fix: the caller's empty classifier was the whole report, so the document's
      // own marker was never looked at. Both lanes still ran, which is what makes this an absence
      // of the finding rather than an absence of the run.
      expect(laneStates(outcome)).toEqual([
        ["wiki", "succeeded"],
        ["kg", "succeeded"],
      ]);
      expect(outcome.lint?.decision).toBe("proceed");
      const marked = reported(outcome).filter((finding) => finding.rule === MALFORMED_RULE);
      expect(marked.map((finding) => finding.file)).toEqual([project.source]);
      expect(marked.map((finding) => finding.dimension)).toEqual(["wiki"]);
    } finally {
      await release();
    }
  }, 60_000);

  it("reports the finding exactly ONCE when the dimension authority installs no classifier", async () => {
    const { harness, release } = await provisionStack("wiki-lint-once");
    try {
      const project = await makeProject(MARKED, "marked.md");

      const outcome = await ingest(harness, project);

      // The duplicate-producer guard: one document with one malformed marker is one finding, so a
      // classifier still installed beside the dimension's own report would answer `2` here.
      expect(reported(outcome).filter((finding) => finding.rule === MALFORMED_RULE)).toHaveLength(1);
      expect(outcome.lint?.decision).toBe("proceed");
    } finally {
      await release();
    }
  }, 60_000);
});

describe.skipIf(!provisioned)("a document that trips nothing (S5)", () => {
  it("reports no wiki finding, so the panel is neither empty nor permanently noisy", async () => {
    const { harness, release } = await provisionStack("wiki-lint-clean");
    try {
      const project = await makeProject(CLEAN, "clean.md");

      const outcome = await ingest(harness, project);

      expect(laneStates(outcome)).toEqual([
        ["wiki", "succeeded"],
        ["kg", "succeeded"],
      ]);
      expect(reported(outcome).filter((finding) => finding.dimension === "wiki")).toEqual([]);
      // Present and empty rather than absent: lint RAN over this document and found nothing, which
      // is a different fact from a run where nobody looked.
      expect(outcome.lint?.decision).toBe("proceed");
    } finally {
      await release();
    }
  }, 60_000);
});

describe.skipIf(!provisioned)("a wiki finding is recorded only (S4, S6)", () => {
  it("completes, commits both lanes, and cannot refuse or hold the run", async () => {
    const { harness, release } = await provisionStack("wiki-lint-record-only");
    try {
      const project = await makeProject(MARKED, "marked.md");

      // A refusal is a THROW (`observationOf`), and the hold token is built on that branch only, so
      // a run that RETURNS with `proceed` is the observation that no token was minted: this `await`
      // is the assertion, and the checks below name what the returning run kept.
      const outcome = await ingest(harness, project);

      expect(outcome.lint?.decision).toBe("proceed");
      expect(reported(outcome).filter((finding) => finding.dimension === "wiki")).not.toEqual([]);
      expect(laneStates(outcome)).toEqual([
        ["wiki", "succeeded"],
        ["kg", "succeeded"],
      ]);
      // The projection runs AFTER the commit, so the markdown existing is the commit's own proof:
      // a rolled-back run writes none, and the file it names is the one this ingest produced.
      expect(existsSync(path.join(project.root, "sources", outcome.result.filename))).toBe(true);
    } finally {
      await release();
    }
  }, 60_000);
});
